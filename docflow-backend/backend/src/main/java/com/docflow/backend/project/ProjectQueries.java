package com.docflow.backend.project;

import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.docflow.backend.auth.AccountMapper.Role;
import com.docflow.backend.auth.AccountMapper.User;
import com.docflow.backend.project.ProjectMapper.ProjectRow;
import com.docflow.backend.project.ProjectMapper.WorkdayOverride;
import com.docflow.backend.web.ApiException;

@Service
@Transactional(readOnly = true)
public class ProjectQueries {

    private final ProjectMapper mapper;
    private final Clock clock;

    ProjectQueries(ProjectMapper mapper, Clock clock) {
        this.mapper = mapper;
        this.clock = clock;
    }

    public List<ProjectView> projects(User user) {
        return views(user, visibleProjects(user, null));
    }

    public ProjectView project(User user, String projectId) {
        return views(user, List.of(requireVisible(user, projectId))).getFirst();
    }

    public List<FileView> files(User user, String projectId) {
        requireVisible(user, projectId);
        return fileViews(mapper.files(projectId));
    }

    public List<FileView> lookup(User user, List<String> ids) {
        if (ids == null || ids.isEmpty() || ids.size() > 50 ||
                ids.stream().anyMatch(id -> id == null || id.isBlank() || id.length() > 64)) {
            throw new ApiException(ApiException.Error.INVALID_ARGUMENT);
        }
        if (user.role() == Role.INTERNAL) return fileViews(mapper.lookup(ids, null));
        if (user.organizationId() == null) return List.of();
        return fileViews(mapper.lookup(ids, user.organizationId()));
    }

    private List<FileView> fileViews(List<ProjectMapper.FileRow> rows) {
        return rows.stream().map(file -> new FileView(
                file.id(), file.projectId(), file.name(), file.phase(), file.size(), file.contentType(),
                file.sha256(), file.state(), file.version(), file.updatedAt().toInstant(ZoneOffset.UTC),
                file.uploaderId(), file.relativePath(), file.supersedesFileId(),
                toInstant(file.submittedAt()), file.returnOfFileId(), toInstant(file.returnedAt()),
                file.returnedBy(), file.returnReason(), file.logicalFileId(), file.revisionNo(), file.autoSubmitSelected(), file.reviewStatus(), file.reviewedBy(), toInstant(file.reviewedAt()), file.reviewComment(), file.submissionMethod(), file.bytesChanged())).toList();
    }

    private static Instant toInstant(LocalDateTime date) {
        return date == null ? null : date.toInstant(ZoneOffset.UTC);
    }

    private ProjectRow requireVisible(User user, String projectId) {
        return visibleProjects(user, projectId).stream().findFirst()
                .orElseThrow(() -> new ApiException(ApiException.Error.RESOURCE_NOT_FOUND));
    }

    private List<ProjectRow> visibleProjects(User user, String projectId) {
        if (user.role() == Role.INTERNAL) return mapper.visibleProjects(projectId, null);
        if (user.organizationId() == null) return List.of();
        return mapper.visibleProjects(projectId, user.organizationId());
    }

    private List<ProjectView> views(User user, List<ProjectRow> rows) {
        if (rows.isEmpty()) {
            return List.of();
        }
        Instant serverNow = clock.instant();
        LocalDateTime nowUtc = LocalDateTime.ofInstant(serverNow, ZoneOffset.UTC);
        LocalDate firstCountedDate = WorkdayCalendar.businessDate(nowUtc).plusDays(1);
        LocalDate earliest=rows.stream().map(row->WorkdayCalendar.businessDate(row.opensAt()).plusDays(1))
                .min(LocalDate::compareTo).filter(d->d.isBefore(firstCountedDate)).orElse(firstCountedDate);
        LocalDate lastCutoff = rows.stream().map(row -> WorkdayCalendar.businessDate(row.effectiveClosesAt()))
                .max(LocalDate::compareTo).orElseThrow();
        Map<String, List<WorkdayOverride>> overrides = lastCutoff.isAfter(earliest)
                ? mapper.workdayOverrides(rows.stream().map(ProjectRow::calendarVersion).collect(Collectors.toSet()),
                        earliest, lastCutoff).stream()
                        .collect(Collectors.groupingBy(WorkdayOverride::calendarVersion))
                : Map.of();

        return rows.stream().map(row -> {
            LocalDateTime closes = row.effectiveClosesAt();
            boolean activeGrant = row.grantClosesAt() != null && nowUtc.isBefore(row.grantClosesAt());
            boolean canUpload = user.role() == Role.EXTERNAL && row.organizationId().equals(user.organizationId())
                    && !nowUtc.isBefore(row.opensAt())
                    && nowUtc.isBefore(closes) && (row.closedAt() == null || activeGrant);
            long remaining = countWorkdays(firstCountedDate, WorkdayCalendar.businessDate(closes),
                    overrides.getOrDefault(row.calendarVersion(), List.of()));
            return new ProjectView(row.id(), row.code(), row.name(), row.issuer(), row.organizationId(), row.phase(),
                    row.opensAt().toInstant(ZoneOffset.UTC), row.closesAt().toInstant(ZoneOffset.UTC),
                    closes.toInstant(ZoneOffset.UTC), canUpload, user.role() == Role.INTERNAL, serverNow, remaining, row.calendarVersion(),
                    row.version(),countWorkdays(WorkdayCalendar.businessDate(row.opensAt()).plusDays(1),
                            WorkdayCalendar.businessDate(closes),overrides.getOrDefault(row.calendarVersion(),List.of())),row.pendingReviewCount(),row.savedFileCount());
        }).toList();
    }

    private static long countWorkdays(LocalDate from, LocalDate until, List<WorkdayOverride> overrides) {
        long days = ChronoUnit.DAYS.between(from, until);
        if (days <= 0) {
            return 0;
        }
        long result = days / 7 * 5;
        for (int i = 0; i < days % 7; i++) {
            if (WorkdayCalendar.weekday(from.plusDays(i))) {
                result++;
            }
        }
        for (WorkdayOverride override : overrides) {
            if (!override.localDate().isBefore(from) && override.localDate().isBefore(until) && override.workday() != WorkdayCalendar.weekday(override.localDate())) {
                result += override.workday() ? 1 : -1;
            }
        }
        return result;
    }

    public record ProjectView(String id, String code, String name, String issuer, String organizationId, String phase,
                       Instant opensAt, Instant closesAt, Instant effectiveClosesAt, boolean canUpload, boolean canDownload,
                       Instant serverNow, long remainingWorkdays, String calendarVersion, long version,long totalWorkdays, long pendingReviewCount, long savedFileCount) {}

}
