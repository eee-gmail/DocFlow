package com.docflow.backend.transfer;

import java.time.Clock;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.UUID;

import com.docflow.backend.project.ProjectQueries;
import com.docflow.backend.project.ProjectQueries.ProjectView;
import com.docflow.backend.project.WorkdayCalendar;
import com.docflow.backend.transfer.TransferRecords.Actor;
import com.docflow.backend.web.ApiException;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

import static com.docflow.backend.auth.AccountMapper.Role.INTERNAL;
import static com.docflow.backend.web.ApiException.Error.*;

@Service
class ProjectManagement {

    private final TransferRecords records;
    private final ProjectWindows windows;
    private final ProjectQueries queries;
    private final WorkdayCalendar calendar;
    private final WindowSettlement settlement;
    private final TransactionTemplate transaction;
    private final Clock clock;

    ProjectManagement(TransferRecords records, ProjectWindows windows, ProjectQueries queries,
                      WorkdayCalendar calendar, WindowSettlement settlement, TransactionTemplate transaction, Clock clock) {
        this.records = records;
        this.windows = windows;
        this.queries = queries;
        this.calendar = calendar;
        this.settlement = settlement;
        this.transaction = transaction;
        this.clock = clock;
    }

    ProjectView create(Actor actor, String key, Create input) {
        internal(actor);
        if (input == null || !valid(input.code, 64) || !valid(input.name, 255) || !valid(input.issuer, 255)
                || !valid(input.organizationId, 36)) {
            throw new ApiException(INVALID_ARGUMENT);
        }
        LocalDateTime accepted = event(input.acceptedAt);
        return transaction.execute(tx -> records.idempotent(actor, "PROJECT_CREATE", key, input, ProjectView.class, 201, () -> {
            if (records.db.sql("SELECT id FROM organization WHERE id = ? AND kind = 'SPONSOR'")
                    .param(input.organizationId).query(String.class).optional().isEmpty()) {
                throw new ApiException(INVALID_ARGUMENT);
            }
            String id = UUID.randomUUID().toString();
            try {
                records.db.sql("INSERT INTO project (id, organization_id, code, name, issuer) VALUES (?, ?, ?, ?, ?)")
                        .params(id, input.organizationId, input.code, input.name, input.issuer).update();
            } catch (DuplicateKeyException duplicate) {
                throw new ApiException(STATE_CONFLICT);
            }
            insertPhase(id, "ACCEPTANCE", accepted);
            records.audit(actor, id, null, "PROJECT_CREATE", null);
            return queries.project(actor.user(), id);
        }));
    }

    ProjectView edit(Actor actor, String id, String key, Edit input) {
        internal(actor);
        if (input == null || !valid(input.name, 255) || !valid(input.issuer, 255) || !validVersion(input.version)) {
            throw new ApiException(INVALID_ARGUMENT);
        }
        return transaction.execute(tx -> records.idempotent(actor, "PROJECT_EDIT", key, new Request(id, input),
                ProjectView.class, 200, () -> {
                    requireVersion(windows.project(id, true), input.version);
                    records.db.sql("UPDATE project SET name = ?, issuer = ?, version = version + 1 WHERE id = ?")
                            .params(input.name, input.issuer, id).update();
                    records.audit(actor, id, null, "PROJECT_EDIT", null);
                    return queries.project(actor.user(), id);
                }));
    }

    ProjectView advance(Actor actor, String id, String key, Advance input) {
        internal(actor);
        if (input == null || !validVersion(input.version)) {
            throw new ApiException(INVALID_ARGUMENT);
        }
        LocalDateTime registration = event(input.registrationAt);
        return transaction.execute(tx -> records.idempotent(actor, "PROJECT_PHASE", key, new Request(id, input),
                ProjectView.class, 200, () -> {
                    var window = windows.lock(windows.project(id).currentPhaseId());
                    requireVersion(window.project(), input.version);
                    if (!window.current() || !window.phase().phase().equals("ACCEPTANCE")) {
                        throw new ApiException(STATE_CONFLICT);
                    }
                    if (!registration.isAfter(window.phase().opensAt())) {
                        throw new ApiException(INVALID_ARGUMENT);
                    }
                    LocalDateTime time = LocalDateTime.now(clock);
                    settlement.close(window, time);
                    insertPhase(id, "REGISTRATION", registration);
                    records.db.sql("UPDATE project SET version = version + 1 WHERE id = ?").param(id).update();
                    records.audit(actor, id, null, "PHASE_ADVANCE", null);
                    return queries.project(actor.user(), id);
                }));
    }

    private void insertPhase(String id, String phase, LocalDateTime opens) {
        LocalDateTime now = LocalDateTime.now(clock);
        String calendarVersion = calendar.active(now);
        String phaseId = UUID.randomUUID().toString();
        records.db.sql("""
                INSERT INTO project_phase (id, project_id, phase, calendar_version, workday_count, opens_at, closes_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """).params(phaseId, id, phase, calendarVersion, calendar.days(), opens,
                        calendar.cutoff(opens, calendarVersion)).update();
        records.db.sql("UPDATE project SET current_phase_id = ? WHERE id = ?").params(phaseId, id).update();
    }

    private LocalDateTime event(OffsetDateTime input) {
        if (input == null || input.toInstant().isAfter(clock.instant())) {
            throw new ApiException(INVALID_ARGUMENT);
        }
        LocalDateTime utc = input.withOffsetSameInstant(ZoneOffset.UTC).toLocalDateTime();
        if (utc.getYear() < 1000) {
            throw new ApiException(INVALID_ARGUMENT);
        }
        return utc;
    }

    private static void internal(Actor actor) {
        if (actor.user().role() != INTERNAL) {
            throw new ApiException(ROLE_FORBIDDEN);
        }
    }

    private static boolean valid(String text, int max) {
        return text != null && !text.isBlank() && text.codePointCount(0, text.length()) <= max
                && text.codePoints().noneMatch(Character::isISOControl);
    }

    private static boolean validVersion(Long version) {
        return version != null && version >= 1;
    }

    private static void requireVersion(ProjectWindows.Project project, long version) {
        if (project.version() != version) {
            throw new ApiException(VERSION_MISMATCH);
        }
    }

    record Create(String code, String name, String issuer, String organizationId, OffsetDateTime acceptedAt) {}
    record Edit(String name, String issuer, Long version) {}
    record Advance(OffsetDateTime registrationAt, Long version) {}
    private record Request(String projectId, Object body) {}
}
