package com.docflow.backend.web;

import java.util.List;

public final class ApiException extends RuntimeException {

    public static final String REQUEST_ID = "X-Request-Id";

    public enum Error {
        INVALID_CREDENTIALS(401, "用户名或密码错误"),
        SESSION_EXPIRED(401, "请重新登录"),
        CSRF_INVALID(403, "请求令牌校验失败"),
        ROLE_FORBIDDEN(403, "当前角色无权进行此操作"),
        UPLOAD_WINDOW_CLOSED(403, "上传窗口已关闭"),
        RESOURCE_NOT_FOUND(404, "资源不存在或不可访问"),
        STATE_CONFLICT(409, "当前状态不允许该操作"),
        CHUNK_CONFLICT(409, "该片号已确认其他内容"),
        IDEMPOTENCY_CONFLICT(409, "幂等键已用于不同的请求"),
        UPLOAD_EXPIRED(410, "上传任务已过期"),
        DOWNLOAD_EXPIRED(410, "下载会话已过期"),
        VERSION_MISMATCH(412, "请刷新文件版本"),
        INVALID_ARGUMENT(422, "请求参数不合法"),
        INVALID_CHUNK(422, "分片大小或片号不合法"),
        HASH_MISMATCH(422, "文件摘要校验失败"),
        RATE_LIMITED(429, "请求过于频繁，请稍后重试"),
        INTERNAL_ERROR(500, "服务暂时不可用");

        final int status;
        final String message;

        Error(int status, String message) {
            this.status = status;
            this.message = message;
        }
    }

    final Error error;
    final Integer retryAfter;
    final List<FileError> details;

    public ApiException(Error error) {
        this(error, null);
    }

    public ApiException(Error error, Integer retryAfter) {
        this(error, retryAfter, null);
    }

    private ApiException(Error error, Integer retryAfter, List<FileError> details) {
        super(error.message);
        this.error = error;
        this.retryAfter = retryAfter;
        this.details = details;
    }

    public String code() {
        return error.name();
    }

    public ApiException forFile(String id) {
        return new ApiException(error, retryAfter, List.of(new FileError(id, code(), error.message)));
    }

    record FileError(String fileId, String code, String message) {}
}
