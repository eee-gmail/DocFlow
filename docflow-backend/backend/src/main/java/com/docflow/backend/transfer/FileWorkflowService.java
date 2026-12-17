package com.docflow.backend.transfer;

import java.io.IOException;
import java.time.Clock;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.UUID;

import com.docflow.backend.auth.AccountMapper.Role;
import com.docflow.backend.project.FileView;
import com.docflow.backend.project.ProjectQueries;
import com.docflow.backend.project.ProjectQueries.ProjectView;
import com.docflow.backend.transfer.ProjectWindows.Window;
import com.docflow.backend.transfer.TransferRecords.Actor;
import com.docflow.backend.transfer.TransferRecords.FileVersion;
import com.docflow.backend.transfer.TransferRecords.StoredFile;
import com.docflow.backend.web.ApiException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import static com.docflow.backend.web.ApiException.Error.*;

@Service
class FileWorkflowService {

    private final TransferRecords records;
    private final ProjectWindows windows;
    private final ProjectQueries projects;
    private final FileStorage storage;
    private final WindowSettlement settlement;
    private final Clock clock;
    private final TransactionTemplate transaction;

    FileWorkflowService(TransferRecords records, ProjectWindows windows, ProjectQueries projects,
                        FileStorage storage, WindowSettlement settlement, PlatformTransactionManager manager, Clock clock) {
        this.records = records;
        this.windows = windows;
        this.projects = projects;
        this.storage = storage;
        this.settlement = settlement;
        this.clock = clock;
        this.transaction = new TransactionTemplate(manager);
    }

    ProjectView extend(Actor actor, String projectId, String key, Grant request) {
        requireRole(actor, Role.INTERNAL);
        if (request == null || request.until == null || !validReason(request.reason)) {
            throw new ApiException(INVALID_ARGUMENT);
        }
        LocalDateTime until = request.until.withOffsetSameInstant(ZoneOffset.UTC).toLocalDateTime();
        if (until.getYear() > 9999) {
            throw new ApiException(INVALID_ARGUMENT);
        }
        return transaction.execute(tx -> records.idempotent(actor, "GRANT", key,
                new ProjectRequest(projectId, request), ProjectView.class, 201, () -> {
            Window window = currentWindow(projectId);
            if (!until.isAfter(now()) || !until.isAfter(window.effectiveClosesAt())) {
                throw new ApiException(INVALID_ARGUMENT);
            }
            LocalDateTime time = now();
            if (!time.isBefore(window.effectiveClosesAt())) {
                settlement.close(window, time);
                records.db.sql("UPDATE project_phase SET window_seq = window_seq + 1, closed_at = NULL WHERE id = ?")
                        .param(window.phase().id()).update();
            }
            records.db.sql("""
                    INSERT INTO window_grant (id, phase_id, granted_by, scope, expires_at, reason)
                    VALUES (?, ?, ?, 'UPLOAD', ?, ?)
                    """).params(UUID.randomUUID().toString(), window.phase().id(), actor.user().id(), until,
                    request.reason).update();
            records.db.sql("UPDATE project SET version = version + 1 WHERE id = ?").param(projectId).update();
            records.audit(actor, projectId, null, "GRANT", null, null, null, request.reason,
                    window.phase().closesAt(), until);
            return projects.project(actor.user(), projectId);
        }));
    }

    List<FileView> returnFiles(Actor actor, String projectId, String key, ReturnFiles request) {
        requireRole(actor, Role.INTERNAL);
        if (request == null || !("ACCEPTANCE".equals(request.phase) || "REGISTRATION".equals(request.phase))
                || !validReason(request.reason)) {
            throw new ApiException(INVALID_ARGUMENT);
        }
        validateFiles(request.files, 100);
        FileView[] drafts = transaction.execute(tx -> records.idempotent(actor, "RETURN", key,
                new ProjectRequest(projectId, request), FileView[].class, 200, () -> {
            Window window = currentWindow(projectId);
            if (!window.phase().phase().equals(request.phase)) {
                throw new ApiException(STATE_CONFLICT);
            }
            LocalDateTime time = now();
            window.requireOpen(time);
            var originals = request.files.stream().map(target -> {
                StoredFile original = records.file(target.fileId(), true);
                if (!window.phase().id().equals(original.phaseId()) || original.archivedAt() != null
                        || !"SUBMITTED".equals(original.state())) {
                    throw new ApiException(STATE_CONFLICT).forFile(target.fileId());
                }
                original.requireVersion(target.version());
                return original;
            }).toList();
            return originals.stream().map(file -> returnToDraft(actor, file, time, request.reason)).toArray(FileView[]::new);
        }));
        return Arrays.asList(drafts);
    }

    private FileView returnToDraft(Actor actor, StoredFile original, LocalDateTime returnedAt, String reason) {
        String draft = UUID.randomUUID().toString();
        records.db.sql("UPDATE file_record SET archived_at = ?, review_status='RETURNED', reviewed_at=?, reviewed_by=?, review_comment=? WHERE id = ?")
                .params(returnedAt,returnedAt,actor.user().id(),reason, original.id()).update();
        records.db.sql("""
                INSERT INTO file_record (id, phase_id, uploader_id, supersedes_file_id, name, relative_path,
                    media_type, storage_key, size_bytes, sha256, verified_at,
                    return_of_file_id, returned_at, returned_by, return_reason)
                SELECT :draft, phase_id, uploader_id, id, name, relative_path, media_type, storage_key, size_bytes,
                    sha256, verified_at, id, :time, :reviewer, :reason
                FROM file_record WHERE id = :original
                """).param("draft", draft).param("time", returnedAt).param("reviewer", actor.user().id())
                .param("reason", reason).param("original", original.id()).update();
        int next=records.db.sql("SELECT MAX(revision_no)+1 FROM file_record WHERE logical_file_id=?").param(original.logicalFileId()).query(Integer.class).single();
        records.db.sql("UPDATE file_record SET logical_file_id=?,revision_no=?,auto_submit_selected=1 WHERE id=?")
               .params(original.logicalFileId(),next,draft).update();
        records.audit(actor, original.projectId(), original.id(), "RETURN", null,
                draft, original.version(), reason, null, null);
        return records.file(draft).view();
    }

    List<FileView> submit(Actor actor, String projectId, String key, Submission request) {
        requireRole(actor, Role.EXTERNAL);
        validateFiles(request == null ? null : request.files, 100);
        ProjectRequest body = new ProjectRequest(projectId, request);
        var project = windows.project(projectId);
        ProjectWindows.requireOrganization(actor, project);
        try {
            FileView[] already = records.replay(actor, "SUBMIT", key, body, FileView[].class);
            if (already != null) {
                return Arrays.asList(already);
            }
            String phaseId = project.currentPhaseId();
            windows.read(phaseId).requireOpen(now());
            var before = request.files.stream().map(target -> {
                StoredFile file = records.file(target.fileId());
                if (!projectId.equals(file.projectId())) {
                    throw new ApiException(RESOURCE_NOT_FOUND);
                }
                if (!phaseId.equals(file.phaseId()) || file.archivedAt() != null || !"SAVED".equals(file.state())) {
                    throw new ApiException(STATE_CONFLICT).forFile(file.id());
                }
                file.requireVersion(target.version());
                verify(file, file.sha256());
                return file;
            }).toList();
            FileView[] submitted = transaction.execute(tx -> records.idempotent(actor, "SUBMIT", key,
                    body, FileView[].class, 200, () -> {
                        Window window = windows.lock(phaseId);
                        ProjectWindows.requireOrganization(actor, window.project());
                        LocalDateTime submittedAt = now();
                        window.requireOpen(submittedAt);
                        return before.stream().map(snapshot -> {
                            StoredFile file = records.requireEditable(projectId, phaseId,
                                    new FileVersion(snapshot.id(), snapshot.version()));
                            if (!snapshot.storageKey().equals(file.storageKey()) || !snapshot.sha256().equals(file.sha256())) {
                                throw new ApiException(STATE_CONFLICT).forFile(file.id());
                            }
                            records.db.sql("""
                                    UPDATE file_record SET state = 'SUBMITTED', submission_method='MANUAL', auto_submit_selected=0,pinned=0,
                        review_status=IF(return_of_file_id IS NULL,'PENDING_CHECK','PENDING_RECHECK'), submitted_at = ?, submitted_sha256 = sha256,
                                        version = version + 1 WHERE id = ?
                                    """).params(submittedAt, file.id()).update();
                            records.archiveSiblings(file.id());
                            records.audit(actor, projectId, file.id(), "SUBMIT", null);
                            return records.file(file.id()).view();
                        }).toArray(FileView[]::new);
                    }));
            return Arrays.asList(submitted);
        } catch (ApiException failure) {
            if (!"IDEMPOTENCY_CONFLICT".equals(failure.code())) {
                FileView[] already = records.replay(actor, "SUBMIT", key, body, FileView[].class);
                if (already != null) {
                    return Arrays.asList(already);
                }
            }
            records.auditFailure(actor, projectId, null, "SUBMIT", failure.code());
            throw failure;
        }
    }

    Integrity recheck(Actor actor, String fileId) {
        requireRole(actor, Role.INTERNAL);
        StoredFile file = records.file(fileId);
        if(file.archivedAt()!=null) throw new ApiException(STATE_CONFLICT);
        String expected = records.db.sql("SELECT submitted_sha256 FROM file_record WHERE id = ? AND state = 'SUBMITTED'")
                .param(fileId).query(String.class).optional().orElseThrow(() -> new ApiException(STATE_CONFLICT));
        try {
            verify(file, expected);
        } catch (ApiException failure) {
            records.auditFailure(actor, file.projectId(), file.id(), "VERIFY", failure.code());
            throw failure;
        }
        records.audit(actor, file.projectId(), file.id(), "VERIFY", null);
        return new Integrity(file.id(), expected, now().toInstant(ZoneOffset.UTC));
    }

    private void verify(StoredFile file, String expected) {
        try {
            if (storage.matches(file.storageKey(), file.size(), expected)) {
                return;
            }
        } catch (IOException missingObject) {
            throw new ApiException(HASH_MISMATCH).forFile(file.id());
        }
        throw new ApiException(HASH_MISMATCH).forFile(file.id());
    }

    record Integrity(String fileId, String sha256, java.time.Instant verifiedAt) {}

    void remove(Actor actor, String fileId, String ifMatch) {
        requireRole(actor, Role.EXTERNAL);
        if (ifMatch == null || !ifMatch.matches("\"[1-9][0-9]{0,18}\"")) {
            throw new ApiException(INVALID_ARGUMENT);
        }
        long version;
        try {
            version = Long.parseLong(ifMatch.substring(1, ifMatch.length() - 1));
        } catch (NumberFormatException outOfRange) {
            throw new ApiException(INVALID_ARGUMENT);
        }
        transaction.executeWithoutResult(tx -> {
            StoredFile original = records.file(fileId);
            Window window = windows.lock(original.phaseId());
            ProjectWindows.requireOrganization(actor, window.project());
            window.requireOpen(now());
            records.requireEditable(original.projectId(), original.phaseId(), new FileVersion(fileId, version));
            records.db.sql("UPDATE file_record SET deleted_at = ?, version = version + 1 WHERE id = ?")
                    .params(now(), fileId).update();
            if(original.autoSubmitSelected()) records.db.sql("SELECT id FROM file_record WHERE logical_file_id=? AND archived_at IS NULL AND deleted_at IS NULL ORDER BY revision_no DESC LIMIT 1 FOR UPDATE")
                    .param(original.logicalFileId()).query(String.class).optional().ifPresent(id->records.choose(original.logicalFileId(),id,false));
            records.audit(actor, original.projectId(), fileId, "DELETE", null);
        });
    }

    private Window currentWindow(String projectId) {
        Window window = windows.lock(windows.project(projectId).currentPhaseId());
        if (!window.current()) {
            throw new ApiException(STATE_CONFLICT);
        }
        return window;
    }

    private static void validateFiles(List<FileVersion> files, int maximum) {
        if (files == null || files.isEmpty() || files.size() > maximum) {
            throw new ApiException(INVALID_ARGUMENT);
        }
        var ids = new HashSet<String>();
        for (FileVersion file : files) {
            if (file == null || !file.valid() || !ids.add(file.fileId())) {
                throw new ApiException(INVALID_ARGUMENT);
            }
        }
    }

    private static boolean validReason(String reason) {
        return reason != null && !reason.isBlank() && reason.codePointCount(0, reason.length()) <= 200
                && reason.codePoints().noneMatch(Character::isISOControl);
    }

    private static void requireRole(Actor actor, Role role) {
        if (actor.user().role() != role) {
            throw new ApiException(ROLE_FORBIDDEN);
        }
    }

    private LocalDateTime now() {
        return LocalDateTime.now(clock);
    }

    record Grant(OffsetDateTime until, String reason) {}

    record ReturnFiles(String phase, List<FileVersion> files, String reason) {}

    record Submission(List<FileVersion> files) {}

    private record ProjectRequest(String projectId, Object body) {}
}
