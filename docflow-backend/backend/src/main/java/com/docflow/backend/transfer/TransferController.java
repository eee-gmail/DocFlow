package com.docflow.backend.transfer;

import java.io.IOException;
import java.util.List;

import com.docflow.backend.auth.SessionService;
import com.docflow.backend.project.FileView;
import com.docflow.backend.project.ProjectQueries.ProjectView;
import com.docflow.backend.transfer.DownloadService.Selection;
import com.docflow.backend.transfer.FileWorkflowService.Grant;
import com.docflow.backend.transfer.FileWorkflowService.ReturnFiles;
import com.docflow.backend.transfer.FileWorkflowService.Submission;
import com.docflow.backend.transfer.TransferRecords.Actor;
import com.docflow.backend.transfer.TransferRecords.DownloadView;
import com.docflow.backend.transfer.TransferRecords.TaskView;
import com.docflow.backend.transfer.UploadService.Init;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import static com.docflow.backend.web.ApiException.REQUEST_ID;

@RestController
@RequestMapping("/api/v1")
class TransferController {

    private final SessionService sessions;
    private final UploadService upload;
    private final DownloadService download;
    private final FileWorkflowService files;
    private final ProjectManagement projects;

    TransferController(SessionService sessions, UploadService upload, DownloadService download, FileWorkflowService files,
                       ProjectManagement projects) {
        this.sessions = sessions;
        this.upload = upload;
        this.download = download;
        this.files = files;
        this.projects = projects;
    }

    @PostMapping("/projects")
    ResponseEntity<ProjectView> create(@RequestBody ProjectManagement.Create body,
                                       @RequestHeader(value = "Idempotency-Key", required = false) String key,
                                       HttpServletRequest request, HttpServletResponse response) {
        return ResponseEntity.status(201).body(projects.create(actor(request, response, true), key, body));
    }

    @PatchMapping("/projects/{projectId}")
    ProjectView edit(@PathVariable String projectId, @RequestBody ProjectManagement.Edit body,
                     @RequestHeader(value = "Idempotency-Key", required = false) String key,
                     HttpServletRequest request, HttpServletResponse response) {
        return projects.edit(actor(request, response, true), projectId, key, body);
    }

    @PostMapping("/projects/{projectId}/phase")
    ProjectView advance(@PathVariable String projectId, @RequestBody ProjectManagement.Advance body,
                        @RequestHeader(value = "Idempotency-Key", required = false) String key,
                        HttpServletRequest request, HttpServletResponse response) {
        return projects.advance(actor(request, response, true), projectId, key, body);
    }

    @PostMapping("/projects/{projectId}/upload-window")
    ResponseEntity<ProjectView> extend(@PathVariable String projectId, @RequestBody Grant body,
                                       @RequestHeader(value = "Idempotency-Key", required = false) String key,
                                       HttpServletRequest request, HttpServletResponse response) {
        return ResponseEntity.status(201).body(files.extend(actor(request, response, true), projectId, key, body));
    }

    @PostMapping("/projects/{projectId}/return-files")
    List<FileView> returnFiles(@PathVariable String projectId, @RequestBody ReturnFiles body,
                               @RequestHeader(value = "Idempotency-Key", required = false) String key,
                               HttpServletRequest request, HttpServletResponse response) {
        return files.returnFiles(actor(request, response, true), projectId, key, body);
    }

    @PostMapping("/projects/{projectId}/submit")
    List<FileView> submit(@PathVariable String projectId, @RequestBody Submission body,
                          @RequestHeader(value = "Idempotency-Key", required = false) String key,
                          HttpServletRequest request, HttpServletResponse response) {
        return files.submit(actor(request, response, true), projectId, key, body);
    }

    @PostMapping("/files/{fileId}/verify")
    FileWorkflowService.Integrity recheck(@PathVariable String fileId, HttpServletRequest request,
                                          HttpServletResponse response) {
        return files.recheck(actor(request, response, true), fileId);
    }

    @DeleteMapping("/files/{fileId}")
    ResponseEntity<Void> remove(@PathVariable String fileId,
                                @RequestHeader(value = HttpHeaders.IF_MATCH, required = false) String ifMatch,
                                HttpServletRequest request, HttpServletResponse response) {
        files.remove(actor(request, response, true), fileId, ifMatch);
        return ResponseEntity.noContent().build();
    }

    @PostMapping("/uploads/init")
    TaskView init(@RequestBody Init body, @RequestHeader(value = "Idempotency-Key", required = false) String key,
                  HttpServletRequest request, HttpServletResponse response) {
        return upload.init(actor(request, response, true), key, body);
    }

    @GetMapping("/uploads/{id}")
    TaskView task(@PathVariable String id, HttpServletRequest request, HttpServletResponse response) {
        return upload.status(actor(request, response, false), id);
    }

    @DeleteMapping("/uploads/{id}")
    ResponseEntity<Void> cancel(@PathVariable String id, HttpServletRequest request, HttpServletResponse response) {
        upload.cancel(actor(request, response, true), id);
        return ResponseEntity.noContent().build();
    }

    @PutMapping(path = "/uploads/{id}/chunks/{index}", consumes = MediaType.APPLICATION_OCTET_STREAM_VALUE)
    ResponseEntity<Void> chunk(@PathVariable String id, @PathVariable int index,
                               @RequestHeader(value = "X-Chunk-SHA256", required = false) String hash,
                               HttpServletRequest request, HttpServletResponse response) throws IOException {
        upload.chunk(actor(request, response, true), id, index, hash, request.getContentLengthLong(),
                request.getInputStream());
        return ResponseEntity.noContent().build();
    }

    @PostMapping("/uploads/{id}/complete")
    ResponseEntity<TaskView> complete(@PathVariable String id, HttpServletRequest request, HttpServletResponse response) {
        TaskView result = upload.complete(actor(request, response, true), id);
        return ResponseEntity.status(result.status().equals("COMPLETED") ? 200 : 202).body(result);
    }

    @PostMapping("/downloads")
    ResponseEntity<DownloadView> startDownload(@RequestBody Selection body,
                                               @RequestHeader(value = "Idempotency-Key", required = false) String key,
                                               HttpServletRequest request, HttpServletResponse response) {
        return ResponseEntity.status(201).body(download.start(actor(request, response, true), key, body));
    }

    @GetMapping("/downloads/{id}")
    DownloadView downloadStatus(@PathVariable String id, HttpServletRequest request, HttpServletResponse response) {
        return download.status(actor(request, response, false), id);
    }

    @GetMapping("/downloads/{id}/archive")
    void archive(@PathVariable String id, HttpServletRequest request, HttpServletResponse response) throws IOException {
        download.archive(actor(request, response, false), id, response);
    }

    @RequestMapping(path = "/files/{id}/content", method = RequestMethod.HEAD)
    void metadata(@PathVariable String id, @RequestParam(required=false) String mode,
                  @RequestParam(required = false) String downloadId,
                  HttpServletRequest request, HttpServletResponse response) throws IOException {
        download.head(actor(request, response, false), id, mode==null?(downloadId==null?"preview":"download"):mode, downloadId, response);
    }

    @GetMapping("/files/{id}/content")
    void content(@PathVariable String id, @RequestParam(required=false) String mode,
                 @RequestParam(required = false) String downloadId,
                 HttpServletRequest request, HttpServletResponse response) throws IOException {
        download.content(actor(request, response, false), id, downloadId, mode==null?(downloadId==null?"preview":"download"):mode,
                request.getHeader(HttpHeaders.RANGE), request.getHeader(HttpHeaders.IF_RANGE), response);
    }

    private Actor actor(HttpServletRequest request, HttpServletResponse response, boolean write) {
        var user = write ? sessions.requireWriteUser(request) : sessions.requireUser(request);
        return new Actor(user, request.getRemoteAddr(), response.getHeader(REQUEST_ID));
    }
}
