package com.docflow.backend.transfer;

import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.UUID;

import com.docflow.backend.auth.AccountMapper.Role;
import com.docflow.backend.auth.AccountMapper.User;
import com.docflow.backend.auth.SessionService;
import com.docflow.backend.transfer.TransferRecords.Actor;
import com.docflow.backend.transfer.TransferRecords.StoredFile;
import com.docflow.backend.web.ApiException;
import com.fasterxml.jackson.annotation.JsonInclude;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

import static com.docflow.backend.web.ApiException.Error.*;
import static com.docflow.backend.web.ApiException.REQUEST_ID;

@RestController
@RequestMapping("/api/v1/files/{fileId}/annotations")
class AnnotationController {
    private final TransferRecords records;
    private final ProjectWindows windows;
    private final SessionService sessions;

    AnnotationController(TransferRecords records, ProjectWindows windows, SessionService sessions) {
        this.records = records;
        this.windows = windows;
        this.sessions = sessions;
    }

    record Edit(String parentId, String text, Integer page, String quote, Double x, Double y, Boolean resolved) {}
    record Reply(String id, String userId, String role, Instant time, String text) {}
    @JsonInclude(JsonInclude.Include.NON_NULL)
    record Annotation(String id, String userId, String role, Instant time, String text, String fileId,
                      int revisionNo, int page, String quote, Double x, Double y, boolean resolved, List<Reply> replies) {}
    private record Row(String id, String parentId, String userId, String authorRole, LocalDateTime createdAt,
                       String body, String fileId, int revisionNo, Integer pageNo, String excerpt,
                       Double posX, Double posY, boolean resolved) {}

    private StoredFile visibleFile(User user, String id, boolean lock) {
        StoredFile file = records.file(id, lock);
        if (user.role() == Role.EXTERNAL &&
                !windows.project(file.projectId()).organizationId().equals(user.organizationId())) {
            throw new ApiException(RESOURCE_NOT_FOUND);
        }
        return file;
    }

    @GetMapping
    @Transactional(readOnly = true)
    List<Annotation> list(@PathVariable String fileId, HttpServletRequest request) {
        User user = sessions.requireUser(request);
        return threads(visibleFile(user, fileId, false), user.role(), null);
    }

    private List<Annotation> threads(StoredFile file, Role role, String rootId) {
        // Return only submitted revisions, and only returned ones to the sponsor.
        var rows = records.db.sql("""
                SELECT a.id, a.parent_id, a.user_id, a.author_role, a.created_at, a.body, a.file_id,
                       f.revision_no, a.page_no, a.excerpt, a.pos_x, a.pos_y, a.resolved
                FROM file_record f JOIN file_annotation a ON a.file_id = f.id
                WHERE f.phase_id = :phase AND f.logical_file_id = :logical
                  AND f.state = 'SUBMITTED' AND f.deleted_at IS NULL
                  AND (:internal OR f.review_status = 'RETURNED')
                  AND (:root IS NULL OR a.id = :root OR a.parent_id = :root)
                ORDER BY a.parent_id IS NOT NULL, a.created_at, a.id
                """).param("phase", file.phaseId()).param("logical", file.logicalFileId())
                .param("internal", role == Role.INTERNAL).param("root", rootId).query(Row.class).list();
        var result = new LinkedHashMap<String, Annotation>();
        for (Row row : rows) {
            Instant time = row.createdAt.toInstant(ZoneOffset.UTC);
            if (row.parentId == null) {
                result.put(row.id, new Annotation(row.id, row.userId, row.authorRole, time, row.body, row.fileId,
                        row.revisionNo, row.pageNo, row.excerpt, row.posX, row.posY, row.resolved, new ArrayList<>()));
            } else {
                result.get(row.parentId).replies.add(new Reply(row.id, row.userId, row.authorRole, time, row.body));
            }
        }
        return List.copyOf(result.reversed().values());
    }

    @PostMapping
    @Transactional
    Annotation edit(@PathVariable String fileId, @RequestBody Edit edit,
                    @RequestHeader(value = "Idempotency-Key", required = false) String key,
                    HttpServletRequest request, HttpServletResponse response) {
        User user = sessions.requireWriteUser(request);
        Actor actor = new Actor(user, request.getRemoteAddr(), response.getHeader(REQUEST_ID));
        // Serialize replies and state changes with the existing return/approval transaction.
        StoredFile file = visibleFile(user, fileId, true);
        if (user.role() == Role.EXTERNAL) {
            if (!"RETURNED".equals(file.reviewStatus())) throw new ApiException(RESOURCE_NOT_FOUND);
            if (edit.parentId == null || edit.resolved != null) throw new ApiException(ROLE_FORBIDDEN);
        }
        validate(edit);
        return records.idempotent(actor, "ANNOTATION", key, List.of(fileId, edit), Annotation.class, 200,
                () -> save(actor, file, edit));
    }

    private static void validate(Edit edit) {
        if (edit.resolved == null && (edit.text == null || edit.text.isBlank() || edit.text.length() > 1000)) {
            throw new ApiException(INVALID_ARGUMENT);
        }
        if (edit.parentId == null) {
            if (edit.resolved != null || edit.page == null || edit.page < 1
                    || (edit.quote != null && edit.quote.length() > 500)
                    || (edit.x == null) != (edit.y == null)
                    || (edit.x != null && !(edit.x >= 0 && edit.x <= 1 && edit.y >= 0 && edit.y <= 1))) {
                throw new ApiException(INVALID_ARGUMENT);
            }
        } else if (edit.parentId.length() != 36 || edit.quote != null || edit.page != null
                || edit.x != null || edit.y != null || (edit.resolved != null && edit.text != null)) {
            throw new ApiException(INVALID_ARGUMENT);
        }
    }

    private Annotation save(Actor actor, StoredFile file, Edit edit) {
        if (!"SUBMITTED".equals(file.state()) || (edit.parentId == null && file.archivedAt() != null)) {
            throw new ApiException(STATE_CONFLICT);
        }
        if (edit.parentId != null) {
            boolean resolved = records.db.sql("""
                    SELECT resolved FROM file_annotation
                    WHERE id = ? AND file_id = ? AND parent_id IS NULL FOR UPDATE
                    """).params(edit.parentId, file.id()).query(Boolean.class).optional()
                    .orElseThrow(() -> new ApiException(RESOURCE_NOT_FOUND));
            if (edit.resolved == null ? resolved : resolved == edit.resolved) throw new ApiException(STATE_CONFLICT);
        }
        String rootId = edit.parentId;
        String action;
        if (edit.resolved != null) {
            records.db.sql("UPDATE file_annotation SET resolved = ? WHERE id = ?")
                    .params(edit.resolved, rootId).update();
            action = edit.resolved ? "ANNOTATION_RESOLVE" : "ANNOTATION_REOPEN";
        } else {
            String id = UUID.randomUUID().toString();
            records.db.sql("""
                    INSERT INTO file_annotation
                        (id, file_id, parent_id, user_id, author_role, body, page_no, excerpt, pos_x, pos_y)
                    VALUES (:id, :file, :parent, :user, :role, :body, :page, :excerpt, :x, :y)
                    """).param("id", id).param("file", file.id()).param("parent", rootId)
                    .param("user", actor.user().id()).param("role", actor.user().role().name())
                    .param("body", edit.text.strip()).param("page", edit.page).param("excerpt", edit.quote)
                    .param("x", edit.x).param("y", edit.y).update();
            action = rootId == null ? "ANNOTATE" : "ANNOTATION_REPLY";
            if (rootId == null) rootId = id;
        }
        records.audit(actor, file.projectId(), file.id(), action, null);
        return threads(file, actor.user().role(), rootId).getFirst();
    }
}
