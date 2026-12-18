package com.docflow.backend.transfer;

import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Objects;
import java.util.function.Supplier;
import java.util.regex.Pattern;

import com.docflow.backend.auth.AccountMapper.User;
import com.docflow.backend.project.FileView;
import com.docflow.backend.web.ApiException;
import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;

import static com.docflow.backend.web.ApiException.Error.*;

@Component
class TransferRecords {

    static final Pattern SHA256 = Pattern.compile("[a-f0-9]{64}");
    private static final Pattern IDEMPOTENCY_KEY = Pattern.compile("[!-~]{1,128}");
    private static final String FILE = """
            SELECT f.id, ph.project_id, f.name, ph.phase, f.size_bytes AS size, f.media_type AS content_type,
                   f.sha256, f.state, f.version, f.updated_at, f.uploader_id, f.relative_path, f.storage_key,
                   f.phase_id, f.archived_at, f.supersedes_file_id, f.submitted_at, f.return_of_file_id,
                   f.returned_at, f.returned_by, f.return_reason, f.logical_file_id,f.revision_no,f.auto_submit_selected,f.review_status,f.reviewed_by,f.reviewed_at,
                   f.review_comment,f.submission_method,IF(f.state='SUBMITTED' AND f.return_of_file_id IS NOT NULL,
                   f.sha256<>(SELECT o.sha256 FROM file_record o WHERE o.id=f.return_of_file_id),NULL) AS bytes_changed
            FROM file_record f JOIN project_phase ph ON ph.id = f.phase_id
            """;

    final JdbcClient db;
    private final ObjectMapper json;

    TransferRecords(JdbcClient db, ObjectMapper json) {
        this.db = db;
        this.json = json;
    }

    StoredFile file(String id) {
        return file(id, false);
    }

    StoredFile file(String id, boolean lock) {
        return findFile(id, " AND f.deleted_at IS NULL" + (lock ? " FOR UPDATE OF f" : ""));
    }

    // Restrict the lookup itself to the sponsor's live project files, including for every Range request.
    StoredFile sponsorPreview(String id, String organizationId) {
        return db.sql(FILE + """
                JOIN project p ON p.id = ph.project_id
                WHERE f.id = :id AND p.organization_id = :org
                  AND f.deleted_at IS NULL AND f.archived_at IS NULL
                """).param("id", id).param("org", organizationId)
                .query(StoredFile.class).optional().orElseThrow(() -> new ApiException(RESOURCE_NOT_FOUND));
    }

    StoredFile uploadResult(String id) {
        return findFile(id, "");
    }

    private StoredFile findFile(String id, String restrictions) {
        return db.sql(FILE + " WHERE f.id = :id" + restrictions).param("id", id).query(StoredFile.class).optional()
                .orElseThrow(() -> new ApiException(RESOURCE_NOT_FOUND));
    }

    java.util.Optional<StoredFile> reusable(String organization, long size, String sha256) {
        return db.sql(FILE + """
                JOIN project p ON p.id = ph.project_id
                WHERE p.organization_id = :org AND f.sha256 = :sha AND f.size_bytes = :size
                  AND f.deleted_at IS NULL AND f.archived_at IS NULL
                ORDER BY f.id LIMIT 1
                """).param("org", organization).param("sha", sha256).param("size", size)
                .query(StoredFile.class).optional();
    }

    void ensureUnsealed(String logical) {
        if(db.sql("""
            SELECT 1 FROM window_submit_candidate c JOIN file_record f ON f.id=c.file_id
            WHERE f.logical_file_id=? AND c.status IN ('PENDING','RETRYABLE_FAILURE') LIMIT 1 FOR UPDATE
            """).param(logical).query(Integer.class).optional().isPresent()) throw new ApiException(STATE_CONFLICT);
    }

    void archiveSiblings(String id) {
        db.sql("""
            UPDATE file_record f JOIN file_record chosen ON chosen.logical_file_id=f.logical_file_id
            SET f.archived_at=UTC_TIMESTAMP(6),f.auto_submit_selected=0,f.pinned=0
            WHERE chosen.id=? AND f.id<>chosen.id AND f.state='SAVED' AND f.archived_at IS NULL AND f.deleted_at IS NULL
            """).param(id).update();
    }

    void choose(String logical,String id,boolean pin) {
        db.sql("""
            UPDATE file_record SET auto_submit_selected=(id=:id),pinned=(id=:id AND :pin), updated_at=updated_at
            WHERE logical_file_id=:logical AND state='SAVED' AND deleted_at IS NULL AND archived_at IS NULL
            """).param("logical",logical).param("id",id).param("pin",pin).update();
    }

    List<FileView> revisions(String logical, boolean internal) {
        String where=" WHERE f.logical_file_id=? AND f.deleted_at IS NULL"+
            (internal?" AND f.state='SUBMITTED'":"")+" ORDER BY f.revision_no DESC";
        return db.sql(FILE + where).param(logical).query(StoredFile.class).list().stream().map(StoredFile::view).toList();
    }

    StoredFile requireEditable(String projectId, String phaseId, FileVersion input) {
        StoredFile file = file(input.fileId(), true);
        if (!projectId.equals(file.projectId)) {
            throw new ApiException(RESOURCE_NOT_FOUND);
        }
        if (!phaseId.equals(file.phaseId) || file.archivedAt != null || !"SAVED".equals(file.state)) {
            throw new ApiException(STATE_CONFLICT);
        }
        file.requireVersion(input.version);
        ensureUnsealed(file.logicalFileId);
        if (db.sql("""
                SELECT batch_id FROM window_submit_candidate WHERE file_id = ? AND version = ?
                  AND status IN ('PENDING', 'RETRYABLE_FAILURE') LIMIT 1 FOR UPDATE
                """).params(file.id, file.version).query(String.class).optional().isPresent()) {
            throw new ApiException(STATE_CONFLICT).forFile(file.id);
        }
        return file;
    }

    <T> T replay(Actor actor, String operation, String key, Object body, Class<T> type) {
        if (key == null || !IDEMPOTENCY_KEY.matcher(key).matches()) {
            throw new ApiException(INVALID_ARGUMENT);
        }
        try {
            String hash = FileStorage.sha256(json.writeValueAsBytes(body));
            var saved = db.sql("""
                    SELECT request_sha256, response_body FROM idempotency_record
                    WHERE actor_id = ? AND operation = ? AND idempotency_key = ?
                    """).params(actor.user.id(), operation, key).query(Replay.class).optional();
            if (saved.isEmpty()) {
                return null;
            }
            if (!saved.get().requestSha256.equals(hash)) {
                throw new ApiException(IDEMPOTENCY_CONFLICT);
            }
            return saved.get().responseBody == null ? null : json.readValue(saved.get().responseBody, type);
        } catch (JsonProcessingException ex) {
            throw new IllegalStateException("Could not decode idempotent response", ex);
        }
    }

    // Called inside the same transaction as the business write and its audit entry.
    <T> T idempotent(Actor actor, String operation, String key, Object body, Class<T> type,
                     int status, Supplier<T> action) {
        if (key == null || !IDEMPOTENCY_KEY.matcher(key).matches()) {
            throw new ApiException(INVALID_ARGUMENT);
        }
        try {
            String requestHash = FileStorage.sha256(json.writeValueAsBytes(body));
            String user = actor.user.id();
            db.sql("""
                    INSERT INTO idempotency_record (actor_id, operation, idempotency_key, request_sha256)
                    VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE idempotency_key = idempotency_key
                    """).params(user, operation, key, requestHash).update();
            Replay replay = db.sql("""
                    SELECT request_sha256, response_body FROM idempotency_record
                    WHERE actor_id = ? AND operation = ? AND idempotency_key = ? FOR UPDATE
                    """).params(user, operation, key).query(Replay.class).single();
            if (!Objects.equals(replay.requestSha256, requestHash)) {
                throw new ApiException(IDEMPOTENCY_CONFLICT);
            }
            if (replay.responseBody != null) {
                return json.readValue(replay.responseBody, type);
            }
            T response = action.get();
            db.sql("""
                    UPDATE idempotency_record SET state = 'COMPLETED', http_status = ?, response_body = ?
                    WHERE actor_id = ? AND operation = ? AND idempotency_key = ?
                    """).params(status, json.writeValueAsString(response), user, operation, key).update();
            return response;
        } catch (JsonProcessingException ex) {
            throw new IllegalStateException("Could not encode transfer response", ex);
        }
    }

    void audit(Actor actor, String project, String file, String action, String dedupeKey) {
        audit(actor, project, file, action, dedupeKey, null, null, null, null, null);
    }

    void audit(Actor actor, String project, String file, String action, String dedupeKey, String draftFileId,
               Long originalVersion, String reason, LocalDateTime closesAt, LocalDateTime effectiveClosesAt) {
        audit(actor, project, file, action, dedupeKey, draftFileId, originalVersion, reason, closesAt, effectiveClosesAt, null, null, null);
    }

    void uploadStarted(Actor actor, String project, String taskId, String name, long size) {
        audit(actor, project, null, "UPLOAD_START", "upload-start:" + taskId,
                null, null, null, null, null, taskId, name, size);
    }

    private void audit(Actor actor, String project, String file, String action, String dedupeKey, String draftFileId,
               Long originalVersion, String reason, LocalDateTime closesAt, LocalDateTime effectiveClosesAt,
               String taskId, String fileName, Long bytes) {
        User user = actor.user;
        db.sql("""
                INSERT INTO audit_log (actor_id, actor_name, actor_role, organization_id,
                    project_id, file_id, action, result, ip, request_id, dedupe_key,
                    draft_file_id, original_version, reason, closes_at, effective_closes_at, task_id, name, bytes)
                VALUES (:actorId, :name, :role, :org, :project, :file, :action, 'SUCCESS', :ip, :request, :dedupe,
                    :draft, :originalVersion, :reason, :closesAt, :effectiveClosesAt, :taskId, :fileName, :bytes)
                """).param("actorId", user.id()).param("name", user.displayName())
                .param("role", user.role().name()).param("org", user.organizationId())
                .param("project", project).param("file", file).param("action", action)
                .param("ip", actor.ip).param("request", actor.requestId).param("dedupe", dedupeKey)
                .param("taskId", taskId).param("fileName", fileName).param("bytes", bytes)
                .param("draft", draftFileId).param("originalVersion", originalVersion).param("reason", reason)
                .param("closesAt", closesAt).param("effectiveClosesAt", effectiveClosesAt).update();
    }

    void systemAudit(String project, String file, String action, String error, String key) {
        db.sql("""
                INSERT INTO audit_log (actor_name, actor_role, project_id, file_id, action, result, request_id,
                    dedupe_key, reason)
                VALUES ('System', 'SYSTEM', :project, :file, :action, :result, :request, :key, :reason)
                """).param("project", project).param("file", file).param("action", action)
                .param("result", error == null ? "SUCCESS" : "FAILURE").param("reason", error)
                .param("request", java.util.UUID.randomUUID().toString()).param("key", key).update();
    }

    void auditFailure(Actor actor, String project, String file, String action, String error) {
        db.sql("""
                INSERT INTO audit_log (actor_id, actor_name, actor_role, organization_id, project_id, file_id,
                    action, result, ip, request_id, reason)
                VALUES (:user, :name, :role, :org, :project, :file, :action, 'FAILURE', :ip, :request, :reason)
                """).param("user", actor.user().id()).param("name", actor.user().displayName())
                .param("role", actor.user().role().name()).param("org", actor.user().organizationId())
                .param("project", project).param("file", file).param("action", action).param("ip", actor.ip())
                .param("request", actor.requestId()).param("reason", error).update();
    }

    record Actor(User user, String ip, String requestId) {}

    private record Replay(String requestSha256, String responseBody) {}

    record FileVersion(String fileId, Long version) {
        boolean valid() {
            return fileId != null && !fileId.isBlank() && version != null && version > 0;
        }
    }

    record StoredFile(String id, String projectId, String name, String phase, long size, String contentType,
                      String sha256, String state, long version, LocalDateTime updatedAt, String uploaderId,
                      String relativePath, String storageKey, String phaseId, LocalDateTime archivedAt,
                      String supersedesFileId, LocalDateTime submittedAt, String returnOfFileId,
                      LocalDateTime returnedAt, String returnedBy, String returnReason,
                   String logicalFileId, int revisionNo, boolean autoSubmitSelected, String reviewStatus, String reviewedBy, LocalDateTime reviewedAt, String reviewComment, String submissionMethod, Boolean bytesChanged) {
        FileView view() {
            return new FileView(id, projectId, name, phase, size, contentType, sha256, state, version,
                    updatedAt.toInstant(ZoneOffset.UTC), uploaderId, relativePath, supersedesFileId,
                    toInstant(submittedAt), returnOfFileId, toInstant(returnedAt), returnedBy, returnReason, logicalFileId, revisionNo, autoSubmitSelected, reviewStatus, reviewedBy, toInstant(reviewedAt), reviewComment, submissionMethod, bytesChanged);
        }

        void requireVersion(long expected) {
            if (version != expected) {
                throw new ApiException(VERSION_MISMATCH);
            }
        }

        private static Instant toInstant(LocalDateTime value) {
            return value == null ? null : value.toInstant(ZoneOffset.UTC);
        }
    }

    @JsonInclude(JsonInclude.Include.NON_NULL)
    record TaskView(String uploadId, String status, int chunkSize, int totalChunks, List<Integer> uploadedChunks,
                    Instant expiresAt, FileView file, String errorCode, boolean duplicate) {}

    @JsonInclude(JsonInclude.Include.NON_NULL)
    record DownloadView(String id, String status, Instant expiresAt, String errorCode) {}
}
