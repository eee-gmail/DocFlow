package com.docflow.backend.transfer;

import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.HashSet;
import java.util.List;
import java.util.UUID;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

import com.docflow.backend.transfer.TransferRecords.Actor;
import com.docflow.backend.transfer.TransferRecords.StoredFile;
import com.docflow.backend.web.ApiException;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.ContentDisposition;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

import static com.docflow.backend.web.ApiException.Error.*;
import static java.nio.charset.StandardCharsets.UTF_8;
import static java.nio.file.StandardCopyOption.ATOMIC_MOVE;

@Service
class ZipDownloads {

    private static final Logger log = LoggerFactory.getLogger(ZipDownloads.class);
    private final TransferRecords records;
    private final FileStorage storage;
    private final TransactionTemplate transaction;
    private final long maxBytes;

    ZipDownloads(TransferRecords records, FileStorage storage, TransactionTemplate transaction,
                 @Value("${docflow.zip-max-bytes:10737418240}") long maxBytes) {
        this.records = records;
        this.storage = storage;
        this.transaction = transaction;
        this.maxBytes = maxBytes;
    }

    void addItems(String id, List<StoredFile> files) {
        if (files.size() > 1 && files.stream().mapToLong(StoredFile::size).sum() > maxBytes) {
            throw new ApiException(INVALID_ARGUMENT);
        }
        var names = new HashSet<String>();
        for (int index = 0; index < files.size(); index++) {
            StoredFile file = files.get(index);
            String name = files.size() == 1 ? null : archiveName(file, names);
            records.db.sql("""
                    INSERT INTO download_item (download_id, file_id, position, version, archive_entry)
                    VALUES (:id, :file, :position, :version, :entry)
                    """).param("id", id).param("file", file.id()).param("position", index)
                    .param("version", file.version()).param("entry", name).update();
        }
    }

    private static String archiveName(StoredFile file, HashSet<String> used) {
        String original = file.relativePath() == null ? file.name() : file.relativePath();
        String[] parts = original.split("/", -1);
        for (int index = 0; index < parts.length; index++) {
            String clean = parts[index].replaceAll("[\\\\:\\p{Cntrl}<>|?*\"]", "_").replaceAll("[. ]+$", "");
            if (clean.isBlank() || clean.matches("(?i)(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(\\..*)?")) {
                clean = "_" + clean;
            }
            parts[index] = clean;
        }
        String candidate = String.join("/", parts);
        int suffix = 0;
        while (collides(used, candidate)) {
            candidate = "_duplicate_" + file.id() + "_" + ++suffix + "/" + parts[parts.length - 1];
        }
        used.add(candidate.toLowerCase(java.util.Locale.ROOT));
        return candidate;
    }

    private static boolean collides(HashSet<String> used, String path) {
        String key = path.toLowerCase(java.util.Locale.ROOT);
        return used.stream().anyMatch(previous -> key.equals(previous) || key.startsWith(previous + "/")
                || previous.startsWith(key + "/"));
    }

    @Scheduled(fixedDelayString = "${docflow.zip-interval-ms:1000}")
    void run() {
        LocalDateTime now = now();
        var task = records.db.sql("""
                SELECT id FROM download_task WHERE kind = 'ZIP' AND status = 'BUILDING' AND expires_at > :now
                    AND (build_lease_until IS NULL OR build_lease_until <= :now)
                ORDER BY created_at, id LIMIT 1
                """).param("now", now).query(String.class).optional();
        if (task.isEmpty()) {
            return;
        }
        String id = task.get();
        String token = UUID.randomUUID().toString();
        int claimed = records.db.sql("""
                UPDATE download_task SET build_token = :token, build_lease_until = :lease
                WHERE id = :id AND status = 'BUILDING' AND expires_at > :now
                    AND (build_lease_until IS NULL OR build_lease_until <= :now)
                """).param("id", id).param("token", token).param("lease", now.plusHours(2)).param("now", now).update();
        if (claimed == 1) {
            build(id, token);
        }
    }

    private void build(String id, String token) {
        String temp = "archives/" + token + ".tmp";
        String key = "archives/" + token + ".zip";
        try {
            try (ZipOutputStream zip = new ZipOutputStream(Files.newOutputStream(storage.resolve(temp)), UTF_8)) {
                zip.setLevel(java.util.zip.Deflater.BEST_SPEED);
                for (Item item : items(id)) {
                    StoredFile file = records.uploadResult(item.fileId);
                    zip.putNextEntry(new ZipEntry(item.entry));
                    if (!storage.writeVerified(file.storageKey(), file.size(), file.sha256(), zip)) {
                        throw new ApiException(HASH_MISMATCH);
                    }
                    zip.closeEntry();
                }
            }
            Files.move(storage.resolve(temp), storage.resolve(key), ATOMIC_MOVE);
        } catch (IOException | ApiException failure) {
            log.warn("ZIP generation failed for {}", id, failure);
            records.db.sql("""
                    UPDATE download_task SET status = 'FAILED', error_code = ?, build_lease_until = NULL
                    WHERE id = ? AND status = 'BUILDING' AND build_token = ?
                    """).params(failure instanceof ApiException api ? api.code() : INTERNAL_ERROR.name(), id, token).update();
            return;
        } finally {
            storage.discard(temp);
        }
        int saved = records.db.sql("""
                UPDATE download_task SET status = 'READY', archive_storage_key = ?, build_lease_until = NULL
                WHERE id = ? AND status = 'BUILDING' AND build_token = ? AND expires_at > ?
                """).params(key, id, token, now()).update();
        if (saved == 0) {
            storage.discard(key);
        }
    }

    void deliver(Actor actor, String id, HttpServletResponse response) throws IOException {
        var row = records.db.sql("""
                SELECT status, expires_at, archive_storage_key FROM download_task
                WHERE id = ? AND owner_id = ? AND kind = 'ZIP'
                """).params(id, actor.user().id()).query(Archive.class).optional()
                .orElseThrow(() -> new ApiException(RESOURCE_NOT_FOUND));
        if (!row.expiresAt.isAfter(now()) || row.status.equals("EXPIRED")) {
            throw new ApiException(DOWNLOAD_EXPIRED);
        }
        if (!row.status.equals("READY")) {
            throw new ApiException(STATE_CONFLICT);
        }
        for (Item item : items(id)) {
            records.file(item.fileId).requireVersion(item.version);
        }
        var path = storage.resolve(row.archiveStorageKey);
        if (!Files.isRegularFile(path)) {
            throw new ApiException(RESOURCE_NOT_FOUND);
        }
        try (InputStream input = Files.newInputStream(path)) {
            transaction.executeWithoutResult(tx -> {
                int changed = records.db.sql("""
                        UPDATE download_task SET first_downloaded_at = ?
                        WHERE id = ? AND first_downloaded_at IS NULL AND status = 'READY' AND expires_at > ?
                        """).params(now(), id, now()).update();
                if (changed == 1) {
                    for (Item item : items(id)) {
                        StoredFile file = records.uploadResult(item.fileId);
                        records.audit(actor, file.projectId(), file.id(), "DOWNLOAD", "zip:" + id + ":" + file.id());
                    }
                }
            });
            response.setContentType("application/zip");
            response.setHeader("X-Content-Type-Options", "nosniff");
            response.setHeader("Content-Disposition",
                    ContentDisposition.attachment().filename("docflow-" + id + ".zip").build().toString());
            response.setContentLengthLong(Files.size(path));
            input.transferTo(response.getOutputStream());
        }
    }

    private List<Item> items(String id) {
        return records.db.sql("""
                SELECT file_id, version, archive_entry AS entry FROM download_item WHERE download_id = ? ORDER BY position
                """).param(id).query(Item.class).list();
    }

    private static LocalDateTime now() {
        return LocalDateTime.now(ZoneOffset.UTC);
    }

    private record Item(String fileId, long version, String entry) {}
    private record Archive(String status, LocalDateTime expiresAt, String archiveStorageKey) {}
}
