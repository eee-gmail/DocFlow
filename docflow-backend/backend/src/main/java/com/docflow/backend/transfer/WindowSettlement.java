package com.docflow.backend.transfer;

import java.io.IOException;
import java.time.Clock;
import java.time.LocalDateTime;
import java.util.UUID;

import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

@Service
class WindowSettlement {

    private final TransferRecords records;
    private final ProjectWindows windows;
    private final FileStorage storage;
    private final TransactionTemplate transaction;
    private final Clock clock;

    WindowSettlement(TransferRecords records, ProjectWindows windows, FileStorage storage,
                     TransactionTemplate transaction, Clock clock) {
        this.records = records;
        this.windows = windows;
        this.storage = storage;
        this.transaction = transaction;
        this.clock = clock;
    }

    // The caller holds the stage lock. Reopening assigns the next sequence only after taking this snapshot.
    void close(ProjectWindows.Window window, LocalDateTime now) {
        String phase = window.phase().id();
        long sequence = window.phase().windowSeq();
        if (records.db.sql("SELECT id FROM window_close_batch WHERE phase_id = ? AND window_seq = ? FOR UPDATE")
                .params(phase, sequence).query(String.class).optional().isPresent()) {
            return;
        }
        String batch = UUID.randomUUID().toString();
        LocalDateTime effective = window.effectiveClosesAt();
        LocalDateTime cutoff = effective.isBefore(now) ? effective : now;
        records.db.sql("INSERT INTO window_close_batch (id, phase_id, window_seq, cutoff_at) VALUES (?, ?, ?, ?)")
                .params(batch, phase, sequence, cutoff).update();
        records.db.sql("""
                INSERT INTO window_submit_candidate (batch_id, phase_id, file_id, version, storage_key, sha256)
                SELECT ?, f.phase_id, f.id, f.version, f.storage_key, f.sha256 FROM file_record f
                WHERE f.phase_id = ? AND f.auto_submit_selected=1 AND f.state = 'SAVED' AND f.deleted_at IS NULL AND f.archived_at IS NULL
                  AND NOT EXISTS (SELECT 1 FROM window_submit_candidate c WHERE c.file_id = f.id
                    AND c.version = f.version AND c.status IN ('PENDING', 'RETRYABLE_FAILURE'))
                """).params(batch, phase).update();
        records.db.sql("UPDATE project_phase SET closed_at = ? WHERE id = ?").params(now, phase).update();
    }

    @Scheduled(fixedDelayString = "${docflow.settlement-interval-ms:5000}")
    void run() {
        var phases = records.db.sql("""
                SELECT ph.id FROM project_phase ph JOIN project p ON p.current_phase_id = ph.id
                WHERE ph.closes_at <= :now
                  AND NOT EXISTS (SELECT 1 FROM window_grant g WHERE g.phase_id = ph.id
                    AND g.scope = 'UPLOAD' AND g.expires_at > :now)
                  AND NOT EXISTS (SELECT 1 FROM window_close_batch b WHERE b.phase_id = ph.id
                    AND b.window_seq = ph.window_seq)
                ORDER BY ph.closes_at, ph.id LIMIT 25
                """).param("now", LocalDateTime.now(clock)).query(String.class).list();
        for (String phase : phases) {
            transaction.executeWithoutResult(tx -> {
                var window = windows.lock(phase);
                LocalDateTime now = LocalDateTime.now(clock);
                if (window.current() && !now.isBefore(window.effectiveClosesAt())) {
                    close(window, now);
                }
            });
        }

        var candidates = records.db.sql("""
                SELECT c.batch_id, c.phase_id, c.file_id, c.version, c.storage_key, c.sha256, f.size_bytes AS size
                FROM window_submit_candidate c JOIN file_record f ON f.id = c.file_id
                WHERE c.status = 'PENDING' OR (c.status = 'RETRYABLE_FAILURE' AND c.retry_at <= ?)
                ORDER BY c.retry_at, c.batch_id, c.file_id LIMIT 10
                """).param(LocalDateTime.now(clock)).query(Candidate.class).list();
        candidates.forEach(this::verify);
    }

    private void verify(Candidate candidate) {
        String failure;
        try {
            failure = storage.matches(candidate.storageKey, candidate.size, candidate.sha256) ? null : "HASH_MISMATCH";
        } catch (IOException ex) {
            failure = "STORAGE_IO";
        }
        String result = failure;
        transaction.executeWithoutResult(tx -> settle(candidate, result));
    }

    private void settle(Candidate candidate, String failure) {
        var window = windows.lock(candidate.phaseId);
        var attempt = records.db.sql("""
                SELECT attempt_count FROM window_submit_candidate WHERE batch_id = ? AND file_id = ? AND version = ?
                  AND (status = 'PENDING' OR (status = 'RETRYABLE_FAILURE' AND retry_at <= ?)) FOR UPDATE
                """).params(candidate.batchId, candidate.fileId, candidate.version, LocalDateTime.now(clock))
                .query(Integer.class).optional();
        if (attempt.isEmpty()) {
            return;
        }
        LocalDateTime time = LocalDateTime.now(clock);
        if (failure == null) {
            int updated = records.db.sql("""
                    UPDATE file_record SET state = 'SUBMITTED', submission_method='AUTO', auto_submit_selected=0,pinned=0,
                        review_status=IF(return_of_file_id IS NULL,'PENDING_CHECK','PENDING_RECHECK'), submitted_at = ?, submitted_sha256 = sha256,
                        version = version + 1
                    WHERE id = ? AND version = ? AND storage_key = ? AND sha256 = ?
                      AND state = 'SAVED' AND deleted_at IS NULL AND archived_at IS NULL
                    """).params(time, candidate.fileId, candidate.version, candidate.storageKey, candidate.sha256).update();
            if(updated==1) records.archiveSiblings(candidate.fileId);
            if (updated == 0) {
                failure = "STATE_CONFLICT";
            }
        }
        boolean retry = "STORAGE_IO".equals(failure);
        records.db.sql("""
                UPDATE window_submit_candidate SET status = :status, failure_reason = :failure,
                    attempt_count = attempt_count + 1, retry_at = :retry, processed_at = :time
                WHERE batch_id = :batch AND file_id = :file AND version = :version
                """).param("status", failure == null ? "SUBMITTED" : retry ? "RETRYABLE_FAILURE" : "REJECTED")
                .param("failure", failure).param("retry", retry ? time.plusSeconds(30L << Math.min(attempt.get(), 6)) : null)
                .param("time", time).param("batch", candidate.batchId).param("file", candidate.fileId)
                .param("version", candidate.version).update();
        records.systemAudit(window.project().id(), candidate.fileId, "AUTO_SUBMIT", failure,
                "auto:" + candidate.batchId + ":" + candidate.fileId + ":" + attempt.get());
    }

    private record Candidate(String batchId, String phaseId, String fileId, long version,
                             String storageKey, String sha256, long size) {}
}
