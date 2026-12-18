package com.docflow.backend.transfer;

import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;

import com.docflow.backend.auth.AccountMapper.Role;
import com.docflow.backend.transfer.TransferRecords.Actor;
import com.docflow.backend.transfer.TransferRecords.DownloadView;
import com.docflow.backend.transfer.TransferRecords.FileVersion;
import com.docflow.backend.transfer.TransferRecords.StoredFile;
import com.docflow.backend.web.ApiException;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpRange;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import static com.docflow.backend.web.ApiException.Error.*;
import static java.nio.charset.StandardCharsets.UTF_8;

@Service
class DownloadService {

    private final TransferRecords records;
    private final FileStorage storage;
    private final ZipDownloads zip;
    private final TransactionTemplate transaction;

    DownloadService(TransferRecords records, FileStorage storage, ZipDownloads zip, PlatformTransactionManager manager) {
        this.records = records;
        this.storage = storage;
        this.zip = zip;
        this.transaction = new TransactionTemplate(manager);
    }

    DownloadView start(Actor actor, String key, Selection request) {
        requireInternal(actor);
        if (request == null || request.files == null || request.files.isEmpty() || request.files.size() > 100
                || request.files.stream().anyMatch(entry -> entry == null || !entry.valid())
                || request.files.stream().map(FileVersion::fileId).distinct().count() != request.files.size()) {
            throw new ApiException(INVALID_ARGUMENT);
        }
        return transaction.execute(tx -> records.idempotent(actor, "DOWNLOAD_CREATE", key, request, DownloadView.class,
                201, () -> {
                    List<StoredFile> files = request.files.stream().map(entry -> {
                        StoredFile file = records.file(entry.fileId());
                        if(file.archivedAt()!=null) throw new ApiException(RESOURCE_NOT_FOUND);
                        file.requireVersion(entry.version());
                        return file;
                    }).toList();
                    String id = UUID.randomUUID().toString();
                    LocalDateTime expires = now().plusDays(1);
                    boolean archive = files.size() > 1;
                    String status = archive ? "BUILDING" : "READY";
                    records.db.sql("""
                            INSERT INTO download_task (id, owner_id, kind, status, expires_at)
                            VALUES (?, ?, ?, ?, ?)
                            """).params(id, actor.user().id(), archive ? "ZIP" : "SINGLE", status, expires).update();
                    zip.addItems(id, files);
                    return new DownloadView(id, status, expires.toInstant(ZoneOffset.UTC), null);
                }));
    }

    DownloadView status(Actor actor, String id) {
        Download row = download(actor, id);
        return new DownloadView(row.id, row.status, row.expiresAt.toInstant(ZoneOffset.UTC), row.errorCode);
    }

    void archive(Actor actor, String id, HttpServletResponse response) throws IOException {
        requireInternal(actor);
        zip.deliver(actor, id, response);
    }

    private StoredFile readableFile(Actor actor, String fileId, boolean preview) {
        if (preview && actor.user().role() == Role.EXTERNAL) {
            return records.sponsorPreview(fileId, actor.user().organizationId());
        }
        requireInternal(actor);
        StoredFile file = records.file(fileId);
        if (file.archivedAt() != null && !(preview && "RETURNED".equals(file.reviewStatus()))) {
            throw new ApiException(RESOURCE_NOT_FOUND);
        }
        return file;
    }

    void head(Actor actor, String fileId, String mode, String downloadId, HttpServletResponse response) throws IOException {
        boolean preview = previewMode(mode, downloadId);
        StoredFile file = readableFile(actor, fileId, preview);
        requireObject(file);
        if (!preview && downloadId != null) {
            requireBinding(download(actor, downloadId), file);
        }
        metadata(response, file, preview ? previewType(file) : file.contentType());
        if (preview) {
            response.setHeader(HttpHeaders.CONTENT_DISPOSITION,
                    ContentDisposition.inline().filename(file.name(), UTF_8).build().toString());
        }
        response.setContentLengthLong(file.size());
    }

    void content(Actor actor, String fileId, String downloadId, String mode, String range, String ifRange,
                 HttpServletResponse response) throws IOException {
        boolean preview = previewMode(mode, downloadId);
        StoredFile file = readableFile(actor, fileId, preview);
        if (!preview && (downloadId == null || downloadId.isBlank())) {
            throw new ApiException(INVALID_ARGUMENT);
        }
        if (!preview) {
            requireBinding(download(actor, downloadId), file);
        }
        requireObject(file);
        String contentType = preview ? previewType(file) : file.contentType();

        Interval interval;
        try {
            interval = requestedInterval(file, range, ifRange);
        } catch (IllegalArgumentException ex) {
            response.setStatus(416);
            response.setHeader(HttpHeaders.CONTENT_RANGE, "bytes */" + file.size());
            response.setContentLengthLong(0);
            return;
        }
        try (InputStream input = Files.newInputStream(storage.resolve(file.storageKey()))) {
            input.skipNBytes(interval.start);
            if (!preview) {
                recordDownload(actor, downloadId, file);
            }
            metadata(response, file, contentType);
            if (interval.partial) {
                response.setStatus(206);
                response.setHeader(HttpHeaders.CONTENT_RANGE,
                        "bytes " + interval.start + "-" + interval.end + "/" + file.size());
            }
            response.setHeader(HttpHeaders.CONTENT_DISPOSITION,
                    (preview ? ContentDisposition.inline() : ContentDisposition.attachment()).filename(file.name(), UTF_8).build().toString());
            response.setContentLengthLong(interval.end - interval.start + 1);
            long remaining = interval.end - interval.start + 1;
            byte[] buffer = new byte[64 * 1024];
            while (remaining > 0) {
                int read = input.read(buffer, 0, (int) Math.min(remaining, buffer.length));
                if (read < 0) {
                    throw new IOException("Stored file is shorter than its metadata");
                }
                response.getOutputStream().write(buffer, 0, read);
                remaining -= read;
            }
        }
    }

    private void recordDownload(Actor actor, String id, StoredFile file) {
        transaction.executeWithoutResult(tx -> {
            int changed = records.db.sql("""
                    UPDATE download_task SET first_downloaded_at = ? WHERE id = ? AND owner_id = ?
                      AND first_downloaded_at IS NULL AND expires_at > ?
                    """).params(now(), id, actor.user().id(), now()).update();
            if (changed == 1) {
                records.audit(actor, file.projectId(), file.id(), "DOWNLOAD", "download:" + id);
            }
            requireBinding(download(actor, id), file);
        });
    }

    private Download download(Actor actor, String id) {
        requireInternal(actor);
        Download row = records.db.sql("""
                SELECT d.id, d.kind, d.status, d.expires_at, d.error_code, i.file_id, i.version
                FROM download_task d JOIN download_item i ON i.download_id = d.id AND i.position = 0
                WHERE d.id = ? AND d.owner_id = ?
                """).params(id, actor.user().id()).query(Download.class).optional()
                .orElseThrow(() -> new ApiException(RESOURCE_NOT_FOUND));
        if (row.status.equals("EXPIRED") || !row.expiresAt.isAfter(now())) {
            throw new ApiException(DOWNLOAD_EXPIRED);
        }
        return row;
    }

    private static void requireBinding(Download download, StoredFile file) {
        if (!download.kind.equals("SINGLE") || !download.fileId.equals(file.id())) {
            throw new ApiException(RESOURCE_NOT_FOUND);
        }
        if (!download.status.equals("READY") || download.version != file.version()) {
            throw new ApiException(STATE_CONFLICT);
        }
    }

    private void requireObject(StoredFile file) throws IOException {
        var path = storage.resolve(file.storageKey());
        if (!Files.isRegularFile(path) || Files.size(path) != file.size()) {
            throw new ApiException(RESOURCE_NOT_FOUND);
        }
    }

    private static boolean previewMode(String mode, String downloadId) {
        if ("download".equals(mode)) {
            return false;
        }
        if ("preview".equals(mode) && downloadId == null) {
            return true;
        }
        throw new ApiException(INVALID_ARGUMENT);
    }

    private String previewType(StoredFile file) throws IOException {
        String type = storage.previewType(file.storageKey());
        if (type == null) {
            throw new ApiException(INVALID_ARGUMENT);
        }
        return type;
    }

    private static void metadata(HttpServletResponse response, StoredFile file, String contentType) {
        response.setContentType(contentType);
        response.setHeader(HttpHeaders.ETAG, etag(file));
        response.setHeader(HttpHeaders.ACCEPT_RANGES, "bytes");
        response.setHeader("X-File-SHA256", file.sha256());
        response.setHeader("X-Content-Type-Options", "nosniff");
    }

    private static Interval requestedInterval(StoredFile file, String range, String ifRange) {
        if (range == null || (ifRange != null && !ifRange.equals(etag(file)))) {
            return new Interval(0, file.size() - 1, false);
        }
        List<HttpRange> ranges = HttpRange.parseRanges(range);
        if (ranges.size() != 1) {
            throw new IllegalArgumentException("Expected a single byte range");
        }
        HttpRange selected = ranges.getFirst();
        long start = selected.getRangeStart(file.size());
        long end = selected.getRangeEnd(file.size());
        if (start >= file.size() || start > end) {
            throw new IllegalArgumentException("Unsatisfiable byte range");
        }
        return new Interval(start, end, true);
    }

    private static String etag(StoredFile file) {
        return "\"" + file.sha256() + "\"";
    }

    private static void requireInternal(Actor actor) {
        if (actor.user().role() != Role.INTERNAL) {
            throw new ApiException(ROLE_FORBIDDEN);
        }
    }

    private static LocalDateTime now() {
        return LocalDateTime.now(ZoneOffset.UTC);
    }

    record Selection(List<FileVersion> files) {}

    private record Download(String id, String kind, String status, LocalDateTime expiresAt, String errorCode, String fileId,
                            long version) {}

    private record Interval(long start, long end, boolean partial) {}
}
