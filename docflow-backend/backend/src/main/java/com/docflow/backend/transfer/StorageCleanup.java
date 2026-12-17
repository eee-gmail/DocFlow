package com.docflow.backend.transfer;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

@Service
class StorageCleanup {

    private static final Logger log = LoggerFactory.getLogger(StorageCleanup.class);
    private final TransferRecords records;
    private final FileStorage storage;
    private final TransactionTemplate transaction;

    StorageCleanup(TransferRecords records, FileStorage storage, TransactionTemplate transaction) {
        this.records = records;
        this.storage = storage;
        this.transaction = transaction;
    }

    @Scheduled(fixedDelayString = "${docflow.cleanup-interval-ms:60000}")
    void reapExpiredTasks() {
        LocalDateTime now = LocalDateTime.now(ZoneOffset.UTC);
        records.db.sql("""
                UPDATE upload_task SET status = 'EXPIRED', lease_until = NULL
                WHERE expires_at <= :now AND (status = 'UPLOADING'
                    OR (status = 'MERGING' AND (lease_until <= :now OR lease_until IS NULL)))
                """).param("now", now).update();
        var chunks = records.db.sql("""
                SELECT c.upload_id, c.chunk_index, c.storage_key FROM upload_chunk c
                JOIN upload_task t ON t.id = c.upload_id
                WHERE t.status IN ('CANCELLED', 'FAILED', 'EXPIRED')
                    OR (t.status = 'COMPLETED' AND t.expires_at <= ?)
                ORDER BY c.upload_id, c.chunk_index LIMIT 256
                """).param(now).query(Chunk.class).list();
        for (Chunk chunk : chunks) {
            if (delete(chunk.storageKey)) {
                records.db.sql("DELETE FROM upload_chunk WHERE upload_id = ? AND chunk_index = ? AND storage_key = ?")
                        .params(chunk.uploadId, chunk.chunkIndex, chunk.storageKey).update();
            }
        }

        records.db.sql("""
                UPDATE download_task SET status = 'EXPIRED'
                WHERE expires_at <= :now AND status <> 'EXPIRED'
                  AND (build_lease_until IS NULL OR build_lease_until <= :now)
                """).param("now", now).update();
        var archives = records.db.sql("""
                SELECT id, archive_storage_key AS storage_key FROM download_task
                WHERE status = 'EXPIRED' AND archive_storage_key IS NOT NULL LIMIT 64
                """).query(ExpiredArchive.class).list();
        for (ExpiredArchive archive : archives) {
            transaction.executeWithoutResult(tx -> {
                if (delete(archive.storageKey)) {
                    records.db.sql("UPDATE download_task SET archive_storage_key = NULL WHERE id = ? AND status = 'EXPIRED'")
                            .param(archive.id).update();
                }
            });
        }
    }

    @Scheduled(fixedDelayString = "${docflow.orphan-interval-ms:3600000}")
    void reapOrphans() {
        Instant cutoff = Instant.now().minus(7, ChronoUnit.DAYS);
        sweep("staging", "[a-f0-9-]{36}\\.(part|merge)", cutoff, """
                SELECT EXISTS(SELECT 1 FROM upload_chunk WHERE storage_key = ?)
                """);
        sweep("objects", "[a-f0-9-]{36}", cutoff, """
                SELECT EXISTS(SELECT 1 FROM file_record WHERE storage_key = ?)
                """);
        sweep("archives", "[a-f0-9-]{36}\\.(zip|tmp)", cutoff, """
                SELECT EXISTS(SELECT 1 FROM download_task WHERE archive_storage_key = ?
                    OR (build_token = ? AND build_lease_until > UTC_TIMESTAMP(6)))
                """);
    }

    private void sweep(String folder, String pattern, Instant cutoff, String references) {
        try (var paths = Files.newDirectoryStream(storage.resolve(folder))) {
            for (var path : paths) {
                String name = path.getFileName().toString();
                if (!name.matches(pattern) || !Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS)
                        || !Files.getLastModifiedTime(path, LinkOption.NOFOLLOW_LINKS).toInstant().isBefore(cutoff)) {
                    continue;
                }
                String key = folder + "/" + name;
                var query = records.db.sql(references).param(key);
                if (folder.equals("archives")) {
                    query.param(name.substring(0, 36));
                }
                if (!query.query(Boolean.class).single()) {
                    delete(key);
                }
            }
        } catch (IOException ex) {
            log.warn("Could not scan the {} storage directory", folder, ex);
        }
    }

    private boolean delete(String key) {
        try {
            Files.deleteIfExists(storage.resolve(key));
            return true;
        } catch (IOException ex) {
            log.warn("Could not remove expired storage object {}", key, ex);
            return false;
        }
    }

    private record Chunk(String uploadId, int chunkIndex, String storageKey) {}
    private record ExpiredArchive(String id, String storageKey) {}
}
