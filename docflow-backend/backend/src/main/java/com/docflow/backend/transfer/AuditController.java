package com.docflow.backend.transfer;

import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;

import com.docflow.backend.auth.AccountMapper.Role;
import com.docflow.backend.auth.SessionService;
import com.docflow.backend.web.ApiException;
import com.fasterxml.jackson.annotation.JsonInclude;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

import static com.docflow.backend.web.ApiException.Error.*;

@RestController
@RequestMapping("/api/v1/audit-logs")
class AuditController {

    private final SessionService sessions;
    private final TransferRecords records;

    AuditController(SessionService sessions, TransferRecords records) {
        this.sessions = sessions;
        this.records = records;
    }

    @GetMapping
    @Transactional(readOnly = true)
    Page list(HttpServletRequest request, @RequestParam(required = false) String projectId,
              @RequestParam(required = false) String userId, @RequestParam(required = false) String action,
              @RequestParam(required = false) OffsetDateTime from, @RequestParam(required = false) OffsetDateTime to,
              @RequestParam(defaultValue = "1") long page, @RequestParam(defaultValue = "20") int pageSize) {
        if (sessions.requireUser(request).role() != Role.INTERNAL) {
            throw new ApiException(ROLE_FORBIDDEN);
        }
        if (page < 1 || pageSize < 1 || pageSize > 100 || page - 1 > Long.MAX_VALUE / pageSize
                || (from != null && to != null && !from.isBefore(to))) {
            throw new ApiException(INVALID_ARGUMENT);
        }

        StringBuilder where = new StringBuilder(" FROM audit_log WHERE 1=1");
        List<Object> parameters = new ArrayList<>();
        filter(where, parameters, " AND project_id = ?", projectId);
        filter(where, parameters, " AND LOCATE(?,actor_id) = 1", userId);
        filter(where, parameters, " AND action = ?", action);
        filter(where, parameters, " AND occurred_at >= ?", utc(from));
        filter(where, parameters, " AND occurred_at < ?", utc(to));

        long total = records.db.sql("SELECT COUNT(*)" + where).params(parameters).query(Long.class).single();
        parameters.add(pageSize);
        parameters.add((page - 1) * pageSize);
        var items = records.db.sql("""
                SELECT CAST(id AS CHAR) AS id, occurred_at AS time, actor_name AS actor, actor_role AS role,
                    organization_id, project_id, file_id, action, result, ip, request_id, actor_id AS user_id,
                    draft_file_id, original_version, reason, closes_at, effective_closes_at, source, task_id, name, bytes
                """ + where + " ORDER BY occurred_at DESC, audit_log.id DESC LIMIT ? OFFSET ?")
                .params(parameters).query(Log.class).list();
        return new Page(items, total, page, pageSize);
    }

    private static LocalDateTime utc(OffsetDateTime time) {
        if (time == null) {
            return null;
        }
        LocalDateTime result = time.withOffsetSameInstant(ZoneOffset.UTC).toLocalDateTime();
        if (result.getYear() < 1000 || result.getYear() > 9999) {
            throw new ApiException(INVALID_ARGUMENT);
        }
        return result;
    }

    private static void filter(StringBuilder where, List<Object> parameters, String condition, Object value) {
        if (value != null) {
            where.append(condition);
            parameters.add(value);
        }
    }

    record Page(List<Log> items, long total, long page, int pageSize) {}

    @JsonInclude(JsonInclude.Include.NON_NULL)
    record Log(String id, @com.fasterxml.jackson.annotation.JsonFormat(pattern = "uuuu-MM-dd'T'HH:mm:ss.SSSSSS'Z'")
               LocalDateTime time, String actor, String role, String organizationId, String projectId,
               String fileId, String action, String result, String ip, String requestId, String userId,
               String draftFileId, Long originalVersion, String reason,
               @com.fasterxml.jackson.annotation.JsonFormat(pattern = "uuuu-MM-dd'T'HH:mm:ss.SSSSSS'Z'") LocalDateTime closesAt,
               @com.fasterxml.jackson.annotation.JsonFormat(pattern = "uuuu-MM-dd'T'HH:mm:ss.SSSSSS'Z'") LocalDateTime effectiveClosesAt,String source,String taskId,String name,Long bytes) {}
}
