package com.docflow.backend.transfer;

import java.time.LocalDateTime;
import java.util.Objects;

import com.docflow.backend.auth.AccountMapper.Role;
import com.docflow.backend.transfer.TransferRecords.Actor;
import com.docflow.backend.web.ApiException;
import org.springframework.stereotype.Component;

import static com.docflow.backend.web.ApiException.Error.*;

@Component
class ProjectWindows {

    private static final String PROJECT = "SELECT id, organization_id, current_phase_id, version FROM project WHERE id = ?";
    private final TransferRecords records;

    ProjectWindows(TransferRecords records) {
        this.records = records;
    }

    Project project(String id) {
        return project(id, false);
    }

    Project project(String id, boolean lock) {
        return records.db.sql(PROJECT + (lock ? " FOR UPDATE" : "")).param(id).query(Project.class).optional()
                .orElseThrow(() -> new ApiException(RESOURCE_NOT_FOUND));
    }

    Window read(String phaseId) {
        return window(phaseId, false);
    }

    Window lock(String phaseId) {
        return window(phaseId, true);
    }

    private Window window(String phaseId, boolean lock) {
        if (phaseId == null) {
            throw new ApiException(RESOURCE_NOT_FOUND);
        }
        Phase phase = records.db.sql("""
                SELECT id, project_id, phase, opens_at, closes_at, closed_at, window_seq
                FROM project_phase WHERE id = ?
                """ + (lock ? " FOR UPDATE" : "")).param(phaseId).query(Phase.class).optional()
                .orElseThrow(() -> new ApiException(RESOURCE_NOT_FOUND));
        Project project = project(phase.projectId, lock);
        LocalDateTime grant = records.db.sql("""
                SELECT expires_at FROM window_grant WHERE phase_id = ? AND scope = 'UPLOAD'
                ORDER BY expires_at DESC LIMIT 1
                """ + (lock ? " FOR SHARE" : "")).param(phaseId).query(LocalDateTime.class).optional().orElse(null);
        return new Window(project, phase, grant);
    }

    static void requireOrganization(Actor actor, Project project) {
        if (actor.user().role() == Role.EXTERNAL && !project.organizationId.equals(actor.user().organizationId())) {
            throw new ApiException(RESOURCE_NOT_FOUND);
        }
    }

    record Project(String id, String organizationId, String currentPhaseId, long version) {}

    record Phase(String id, String projectId, String phase, LocalDateTime opensAt, LocalDateTime closesAt,
                 LocalDateTime closedAt, long windowSeq) {}

    record Window(Project project, Phase phase, LocalDateTime grant) {
        LocalDateTime effectiveClosesAt() {
            return grant != null && grant.isAfter(phase.closesAt) ? grant : phase.closesAt;
        }

        boolean current() {
            return Objects.equals(project.currentPhaseId, phase.id);
        }

        boolean open(LocalDateTime now) {
            return current() && !now.isBefore(phase.opensAt) && now.isBefore(effectiveClosesAt())
                    && (phase.closedAt == null || (grant != null && now.isBefore(grant)));
        }

        void requireOpen(LocalDateTime now) {
            if (!open(now)) {
                throw new ApiException(UPLOAD_WINDOW_CLOSED);
            }
        }
    }
}
