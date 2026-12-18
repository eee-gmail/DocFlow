package com.docflow.backend.project;

import java.time.Instant;

import com.fasterxml.jackson.annotation.JsonInclude;

@JsonInclude(JsonInclude.Include.NON_NULL)
public record FileView(String id, String projectId, String name, String phase, long size, String contentType,
                       String sha256, String state, long version, Instant updatedAt, String uploaderId,
                       String relativePath, String supersedesFileId, Instant submittedAt, String returnOfFileId,
                       Instant returnedAt, String returnedBy, String returnReason,
                   String logicalFileId, int revisionNo, boolean autoSubmitSelected, String reviewStatus, String reviewedBy, Instant reviewedAt, String reviewComment, String submissionMethod, Boolean bytesChanged) {}
