package com.docflow.backend.transfer;

import java.io.IOException;
import java.io.InputStream;
import java.time.Clock;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.Semaphore;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

import com.docflow.backend.auth.AccountMapper.Role;
import com.docflow.backend.transfer.TransferRecords.Actor;
import com.docflow.backend.transfer.TransferRecords.FileVersion;
import com.docflow.backend.transfer.TransferRecords.StoredFile;
import com.docflow.backend.transfer.TransferRecords.TaskView;
import com.docflow.backend.transfer.ProjectWindows.Phase;
import com.docflow.backend.web.ApiException;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import static com.docflow.backend.web.ApiException.Error.*;

@Service
class UploadService {

    private static final Logger log = LoggerFactory.getLogger(UploadService.class);
    private static final long MAX_FILE_SIZE = 5L * 1024 * 1024 * 1024;
    private static final int MIB = 1024 * 1024;
    private static final String TASK_FIELDS = """
            SELECT id, phase_id, owner_id, name, relative_path, size_bytes, sha256, chunk_size,
                   total_chunks, status, expires_at, generation, lease_until, result_file_id, error_code,
                   replace_file_id, replace_version
            FROM upload_task
            """;

    private final TransferRecords records;
    private final Clock clock;
    private final Semaphore chunkWrites;
    private final FileStorage storage;
    private final ProjectWindows windows;
    private final TransactionTemplate transaction;
    private final ThreadPoolExecutor merger = new ThreadPoolExecutor(2, 2, 0, TimeUnit.SECONDS,
            new ArrayBlockingQueue<>(8), Thread.ofPlatform().name("docflow-merge-", 0).factory());

    UploadService(TransferRecords records, FileStorage storage, ProjectWindows windows, PlatformTransactionManager manager,
                  Clock clock, @Value("${docflow.max-chunk-writes:16}") int maxChunkWrites) {
        if (maxChunkWrites < 1) {
            throw new IllegalArgumentException("docflow.max-chunk-writes must be positive");
        }
        this.clock = clock;
        this.chunkWrites = new Semaphore(maxChunkWrites);
        this.records = records;
        this.storage = storage;
        this.windows = windows;
        this.transaction = new TransactionTemplate(manager);
    }

    @PreDestroy
    void shutdown() {
        merger.shutdown();
    }

    TaskView init(Actor actor, String key, Init request) {
        validate(request);
        requireExternal(actor);
        // Recheck current ownership before returning any cached initialization result.
        ProjectWindows.requireOrganization(actor, windows.project(request.projectId));
        Init effective = request.chunkSize == null ? new Init(request.projectId, request.name, request.size,
                request.sha256, 8 * MIB, request.replace, request.relativePath) : request;
        return transaction.execute(tx -> records.idempotent(actor, "UPLOAD_INIT", key, effective, TaskView.class, 200, () -> {
            var project = windows.project(request.projectId);
            ProjectWindows.requireOrganization(actor, project);
            Phase phase = openPhase(actor, project.currentPhaseId());
            FileVersion replacement = request.replace;
            StoredFile replaced = replacement == null ? null : records.requireEditable(phase.projectId(), phase.id(), replacement);
            String replaceId = replacement == null ? null : replacement.fileId();
            Long replaceVersion = replacement == null ? null : replacement.version();
            var resume = records.db.sql(TASK_FIELDS + """
                    WHERE phase_id = :phase AND owner_id = :owner AND sha256 = :digest AND size_bytes = :size
                      AND chunk_size = :chunkSize AND CAST(name AS BINARY)=CAST(:fileName AS BINARY) AND CAST(relative_path AS BINARY) <=> CAST(:relativePath AS BINARY)
                      AND replace_file_id <=> :replaceId AND replace_version <=> :replaceVersion
                      AND status IN ('UPLOADING', 'MERGING') AND expires_at > :now
                    ORDER BY created_at DESC, id DESC LIMIT 1 FOR UPDATE
                    """).param("phase", phase.id()).param("owner", actor.user().id()).param("digest", request.sha256)
                    .param("size", request.size).param("chunkSize", effective.chunkSize)
                    .param("fileName", request.name).param("relativePath", request.relativePath)
                    .param("replaceId", replaceId).param("replaceVersion", replaceVersion)
                    .param("now", now()).query(Task.class).optional();
            if (resume.isPresent()) {
                return view(resume.get());
            }
            String id = UUID.randomUUID().toString();
            records.db.sql("""
                    INSERT INTO upload_task (id, phase_id, owner_id, name, relative_path,
                       size_bytes, sha256, chunk_size, expires_at, replace_file_id, replace_version)
                    VALUES (:id, :phase, :owner, :name, :relativePath, :size, :sha, :chunkSize, :expires,
                       :replaceId, :replaceVersion)
                    """).param("id", id).param("phase", phase.id()).param("owner", actor.user().id())
                    .param("name", request.name).param("relativePath", request.relativePath)
                    .param("size", request.size).param("sha", request.sha256).param("chunkSize", effective.chunkSize)
                    .param("expires", now().plusDays(7)).param("replaceId", replaceId).param("replaceVersion", replaceVersion)
                    .update();
            records.uploadStarted(actor, phase.projectId(), id, request.name, request.size);
            Task created = task(actor, id, true);
            var reusable = records.reusable(actor.user().organizationId(), created.sizeBytes, created.sha256)
                    .filter(file -> storage.hasLength(file.storageKey(), file.size()));
            if (reusable.isPresent()) {
                StoredFile object = reusable.get();
                publish(actor, phase.projectId(), created, replaced, object.storageKey(), object.contentType());
                created = task(actor, id, true);
            }
            return view(created);
        }));
    }

    TaskView status(Actor actor, String id) {
        return view(task(actor, id, false));
    }

    void chunk(Actor actor, String id, int index, String sha256, long contentLength, InputStream input) throws IOException {
        if (sha256 == null || !TransferRecords.SHA256.matcher(sha256).matches()) {
            throw new ApiException(INVALID_CHUNK);
        }
        requireExternal(actor);
        if (!chunkWrites.tryAcquire()) {
            throw new ApiException(RATE_LIMITED, 2);
        }
        try {
            receiveChunk(actor, id, index, sha256, contentLength, input);
        } finally {
            chunkWrites.release();
        }
    }

    private void receiveChunk(Actor actor, String id, int index, String sha256, long contentLength, InputStream input)
            throws IOException {
        Task initial = task(actor, id, false);
        long expected = initial.chunkLength(index);
        if (contentLength >= 0 && contentLength != expected) {
            throw new ApiException(INVALID_CHUNK);
        }
        // Recheck the window after receiving the bytes, before confirming the chunk.
        transaction.executeWithoutResult(tx -> {
            openPhase(actor, initial.phaseId);
            checkChunk(task(actor, id, true), index, sha256);
        });
        String key = storage.receive(input, expected, sha256);
        try {
            boolean saved = Boolean.TRUE.equals(transaction.execute(tx -> {
                openPhase(actor, initial.phaseId);
                Task locked = task(actor, id, true);
                if (checkChunk(locked, index, sha256)) {
                    return false;
                }
                records.db.sql("""
                        INSERT INTO upload_chunk (upload_id, chunk_index, size_bytes, sha256, storage_key)
                        VALUES (?, ?, ?, ?, ?)
                        """).params(id, index, expected, sha256, key).update();
                return true;
            }));
            if (!saved) {
                storage.discard(key);
            }
        } catch (ApiException ex) {
            storage.discard(key);
            throw ex;
        }
    }

    private boolean checkChunk(Task task, int index, String digest) {
        var existing = records.db.sql("""
                SELECT sha256 FROM upload_chunk WHERE upload_id = ? AND chunk_index = ?
                """).params(task.id, index).query(String.class).optional();
        if (existing.isPresent() && !existing.get().equals(digest)) {
            throw new ApiException(CHUNK_CONFLICT);
        }
        if (existing.isEmpty() && !task.status.equals("UPLOADING")) {
            throw new ApiException(STATE_CONFLICT);
        }
        return existing.isPresent();
    }

    TaskView complete(Actor actor, String id) {
        Task initial = task(actor, id, false);
        Claim claim = transaction.execute(tx -> {
            if (initial.status.equals("COMPLETED")
                    || (initial.status.equals("MERGING") && initial.leaseUntil != null && initial.leaseUntil.isAfter(now()))) {
                return new Claim(view(initial), null);
            }
            Phase phase = openPhase(actor, initial.phaseId);
            Task locked = task(actor, id, true);
            if (locked.status.equals("COMPLETED")
                    || (locked.status.equals("MERGING") && locked.leaseUntil != null && locked.leaseUntil.isAfter(now()))) {
                return new Claim(view(locked), null);
            }
            if (!locked.status.equals("UPLOADING") && !locked.status.equals("MERGING")) {
                throw new ApiException(STATE_CONFLICT);
            }
            List<Chunk> chunks = chunks(id);
            if (chunks.size() != locked.totalChunks) {
                throw new ApiException(STATE_CONFLICT);
            }
            records.db.sql("""
                    UPDATE upload_task SET status = 'MERGING', generation = generation + 1,
                       lease_until = ?, error_code = NULL WHERE id = ?
                    """).params(now().plusMinutes(30), id).update();
            Task claimed = task(actor, id, true);
            return new Claim(view(claimed), new Job(claimed, phase.projectId(), chunks));
        });
        if (claim.job != null) {
            try {
                merger.execute(() -> assemble(actor, claim.job));
            } catch (RejectedExecutionException ex) {
                finishAttempt(claim.job, "UPLOADING", null);
                throw new ApiException(RATE_LIMITED, 2);
            }
        }
        return claim.response;
    }

    private void assemble(Actor actor, Job job) {
        String key = null;
        try {
            key = storage.assemble(job.chunks.stream().map(Chunk::storageKey).toList(), job.task.sizeBytes, job.task.sha256);
            String type = storage.mediaType(key, job.task.name);
            String objectKey = key;
            boolean published = Boolean.TRUE.equals(transaction.execute(tx -> {
                Phase phase = openPhase(actor, job.task.phaseId);
                Task current = task(actor, job.task.id, true);
                if (!current.status.equals("MERGING") || current.generation != job.task.generation) {
                    return false;
                }
                StoredFile replaced = current.replaceFileId == null ? null
                        : records.requireEditable(phase.projectId(), phase.id(),
                                new FileVersion(current.replaceFileId, current.replaceVersion));
                return publish(actor, job.projectId, current, replaced, objectKey, type);
            }));
            if (!published) {
                storage.discard(key);
            }
        } catch (ApiException ex) {
            if (key != null) {
                storage.discard(key);
            }
            boolean closed = ex.code().equals("UPLOAD_WINDOW_CLOSED");
            finishAttempt(job, closed ? "UPLOADING" : "FAILED", ex.code());
        } catch (IOException | RuntimeException ex) {
            log.error("Upload merge failed for {}", job.task.id, ex);
            // An uncertain commit can already reference the object. Leave it available for recovery.
            finishAttempt(job, "UPLOADING", "INTERNAL_ERROR");
        }
    }

    private boolean publish(Actor actor, String projectId, Task current, StoredFile replaced, String objectKey, String type) {
        // openPhase holds the phase lock across deduplication and publication.
        var same=records.db.sql("SELECT id FROM file_record WHERE phase_id=? AND sha256=? AND archived_at IS NULL AND deleted_at IS NULL LIMIT 1 FOR UPDATE")
                .params(current.phaseId,current.sha256).query(String.class).optional();
        if(same.isPresent()){
            if(replaced!=null && !same.get().equals(replaced.id())) throw new ApiException(STATE_CONFLICT);
            records.db.sql("UPDATE upload_task SET status='COMPLETED',duplicate_flag=1,result_file_id=?,lease_until=NULL WHERE id=?")
                    .params(same.get(),current.id).update();
            records.audit(actor,projectId,same.get(),"FILE_DUPLICATE","duplicate:"+current.id);
            return false;
        }
        String file = UUID.randomUUID().toString();
        String path=current.relativePath==null?current.name:current.relativePath;
        var match=records.db.sql("""
            SELECT logical_file_id FROM file_record WHERE phase_id=? AND CAST(COALESCE(relative_path,name) AS BINARY)=CAST(? AS BINARY)
            ORDER BY revision_no DESC LIMIT 1 FOR UPDATE
            """).params(current.phaseId,path).query(String.class).optional();
        String logical=replaced==null?match.orElse(file):replaced.logicalFileId();
        if(match.isPresent()&&!logical.equals(match.get())) throw new ApiException(STATE_CONFLICT);
        records.ensureUnsealed(logical);
        var active=records.db.sql("""
            SELECT id FROM file_record WHERE logical_file_id=? AND deleted_at IS NULL AND archived_at IS NULL
            ORDER BY state='SUBMITTED' DESC,revision_no DESC LIMIT 1 FOR UPDATE
            """).param(logical).query(String.class).optional().map(records::file).orElse(null);
        if(active!=null&&"SUBMITTED".equals(active.state())) throw new ApiException(STATE_CONFLICT);
        StoredFile lineage=replaced!=null?replaced:active;
        if(lineage==null) lineage=records.db.sql("SELECT id FROM file_record WHERE logical_file_id=? AND return_of_file_id IS NOT NULL ORDER BY revision_no DESC LIMIT 1")
                 .param(logical).query(String.class).optional().map(records::uploadResult).orElse(null);
        int rev=records.db.sql("SELECT COALESCE(MAX(revision_no),0)+1 FROM file_record WHERE logical_file_id=?").param(logical).query(Integer.class).single();
        var pin=records.db.sql("SELECT id FROM file_record WHERE logical_file_id=? AND pinned=1 AND archived_at IS NULL AND deleted_at IS NULL LIMIT 1 FOR UPDATE").param(logical).query(String.class).optional();
        records.db.sql("""
                INSERT INTO file_record (id, phase_id, uploader_id, name, relative_path, media_type,
                    storage_key, size_bytes, sha256, verified_at, supersedes_file_id, return_of_file_id,
                    returned_at, returned_by, return_reason)
                VALUES (:id, :phase, :owner, :name, :relativePath, :type, :key, :size, :sha, :verified,
                    :previous, :returnOf, :returnedAt, :returnedBy, :returnReason)
                """).param("id", file).param("phase", current.phaseId).param("owner", current.ownerId)
                .param("name", current.name).param("relativePath", current.relativePath)
                .param("type", type).param("key", objectKey).param("size", current.sizeBytes)
                .param("sha", current.sha256).param("verified", now()).param("previous", current.replaceFileId)
                .param("returnOf", lineage == null ? null : lineage.returnOfFileId())
                .param("returnedAt", lineage == null ? null : lineage.returnedAt())
                .param("returnedBy", lineage == null ? null : lineage.returnedBy())
                .param("returnReason", lineage == null ? null : lineage.returnReason()).update();
        records.db.sql("UPDATE file_record SET logical_file_id=?,revision_no=? WHERE id=?").params(logical,rev,file).update();
        if(pin.isEmpty()||pin.get().equals(current.replaceFileId)) records.choose(logical,file,pin.isPresent());
        if (replaced != null) {
            records.db.sql("UPDATE file_record SET archived_at = ?, version = version + 1 WHERE id = ?")
                    .params(now(), replaced.id()).update();
            records.audit(actor, projectId, file, "REPLACE", "replace:" + current.id);
        }
        records.db.sql("""
                UPDATE upload_task SET status = 'COMPLETED', result_file_id = ?, lease_until = NULL
                WHERE id = ?
                """).params(file, current.id).update();
        records.audit(actor, projectId, file, "UPLOAD_COMPLETE", "upload-complete:" + current.id);
        return true;
    }

    private void finishAttempt(Job job, String status, String code) {
        records.db.sql("""
                UPDATE upload_task SET status = :status, lease_until = NULL, error_code = :code
                WHERE id = :id AND generation = :generation AND status = 'MERGING'
                """).param("status", status).param("code", code).param("id", job.task.id)
                .param("generation", job.task.generation).update();
    }

    void cancel(Actor actor, String id) {
        transaction.executeWithoutResult(tx -> {
            Task task = task(actor, id, true);
            if (task.status.equals("CANCELLED")) {
                return;
            }
            if (!task.status.equals("UPLOADING")) {
                throw new ApiException(STATE_CONFLICT);
            }
            records.db.sql("UPDATE upload_task SET status = 'CANCELLED', error_code = NULL WHERE id = ?")
                    .param(id).update();
            String projectId = records.db.sql("SELECT project_id FROM project_phase WHERE id = ?")
                    .param(task.phaseId).query(String.class).single();
            records.audit(actor, projectId, null, "UPLOAD_CANCEL", "upload-cancel:" + id);
        });
    }

    private Phase openPhase(Actor actor, String id) {
        requireExternal(actor);
        var window = windows.lock(id);
        ProjectWindows.requireOrganization(actor, window.project());
        window.requireOpen(now());
        return window.phase();
    }

    private Task task(Actor actor, String id, boolean lock) {
        requireExternal(actor);
        Task task = records.db.sql(TASK_FIELDS + """
                WHERE id = ? AND owner_id = ? AND EXISTS (
                    SELECT 1 FROM project_phase ph JOIN project p ON p.id = ph.project_id
                    WHERE ph.id = upload_task.phase_id AND p.organization_id = ?
                )
                """ + (lock ? " FOR UPDATE" : ""))
                .params(id, actor.user().id(), actor.user().organizationId()).query(Task.class).optional()
                .orElseThrow(() -> new ApiException(RESOURCE_NOT_FOUND));
        if (!task.expiresAt.isAfter(now()) || task.status.equals("EXPIRED")) {
            throw new ApiException(UPLOAD_EXPIRED);
        }
        return task;
    }

    private List<Chunk> chunks(String id) {
        return records.db.sql("""
                SELECT chunk_index, storage_key FROM upload_chunk WHERE upload_id = ? ORDER BY chunk_index
                """).param(id).query(Chunk.class).list();
    }

    private TaskView view(Task task) {
        String errorCode = task.errorCode;
        if (task.status.equals("UPLOADING")) {
            if (!windows.read(task.phaseId).open(now())) {
                errorCode = UPLOAD_WINDOW_CLOSED.name();
            } else if (UPLOAD_WINDOW_CLOSED.name().equals(errorCode)) {
                errorCode = null;
            }
        }
        return new TaskView(task.id, task.status, task.chunkSize, task.totalChunks,
                chunks(task.id).stream().map(Chunk::chunkIndex).toList(), task.expiresAt.toInstant(ZoneOffset.UTC),
                task.resultFileId == null ? null : records.uploadResult(task.resultFileId).view(), errorCode, task.resultFileId!=null && records.db.sql("SELECT duplicate_flag FROM upload_task WHERE id=?").param(task.id).query(Boolean.class).single());
    }

    private static void requireExternal(Actor actor) {
        if (actor.user().role() != Role.EXTERNAL) {
            throw new ApiException(ROLE_FORBIDDEN);
        }
    }

    private LocalDateTime now() {
        return LocalDateTime.now(clock);
    }

    private static void validate(Init request) {
        if (request == null || request.projectId == null || request.projectId.isBlank()
                || invalidName(request.name) || request.size == null || request.size < 1 || request.size > MAX_FILE_SIZE
                || (request.chunkSize != null && (request.chunkSize < 5 * MIB || request.chunkSize > 10 * MIB))
                || request.sha256 == null || !TransferRecords.SHA256.matcher(request.sha256).matches()
                || (request.replace != null && !request.replace.valid())) {
            throw new ApiException(INVALID_ARGUMENT);
        }
        if (request.relativePath != null) {
            String[] parts = request.relativePath.split("/", -1);
            if (request.relativePath.length() > 1024 || !parts[parts.length - 1].equals(request.name)
                    || java.util.Arrays.stream(parts).anyMatch(UploadService::invalidName)) {
                throw new ApiException(INVALID_ARGUMENT);
            }
        }
    }

    private static boolean invalidName(String name) {
        return name == null || name.isBlank() || name.length() > 255 || name.equals(".") || name.equals("..")
                || name.indexOf('/') >= 0 || name.indexOf('\\') >= 0 || name.indexOf(':') >= 0
                || name.codePoints().anyMatch(Character::isISOControl);
    }

    record Init(String projectId, String name, Long size, String sha256, Integer chunkSize,
                FileVersion replace, String relativePath) {}

    private record Task(String id, String phaseId, String ownerId, String name, String relativePath, long sizeBytes,
                        String sha256, int chunkSize, int totalChunks, String status, LocalDateTime expiresAt,
                        long generation, LocalDateTime leaseUntil, String resultFileId, String errorCode,
                        String replaceFileId, Long replaceVersion) {
        long chunkLength(int index) {
            if (index < 0 || index >= totalChunks) {
                throw new ApiException(INVALID_CHUNK);
            }
            return Math.min(chunkSize, sizeBytes - (long) index * chunkSize);
        }
    }

    private record Chunk(int chunkIndex, String storageKey) {}

    private record Job(Task task, String projectId, List<Chunk> chunks) {}

    private record Claim(TaskView response, Job job) {}
}
