package com.docflow.backend.demo;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

@Component
@Profile("local-demo")
class LocalDemoData implements ApplicationRunner {

    private static final ZoneId SHANGHAI = ZoneId.of("Asia/Shanghai");
    private static final String CALENDAR = "local-demo-v1";

    private final JdbcClient jdbc;
    private final com.docflow.backend.project.WorkdayCalendar calendar;
    private final String passwordA;
    private final String passwordB;
    private final String passwordInternal;
    private final BCryptPasswordEncoder passwords = new BCryptPasswordEncoder();

    LocalDemoData(JdbcClient jdbc, com.docflow.backend.project.WorkdayCalendar calendar, @Value("${docflow.demo.password-a}") String passwordA,
                  @Value("${docflow.demo.password-b}") String passwordB,
                  @Value("${docflow.demo.password-internal}") String passwordInternal) {
        this.jdbc = jdbc;
        this.calendar = calendar;
        this.passwordA = passwordA;
        this.passwordB = passwordB;
        this.passwordInternal = passwordInternal;
    }

    @Override
    @Transactional
    public void run(ApplicationArguments args) {
        LocalDateTime now = LocalDateTime.ofInstant(Instant.now(), ZoneOffset.UTC);
        // Hold the calendar row lock for the whole seed transaction to serialize concurrent starts.
        jdbc.sql("""
                INSERT INTO calendar_version (id, effective_at) VALUES (?, ?)
                ON DUPLICATE KEY UPDATE id = id
                """).params(CALENDAR, now).update();

        createOrganization("org-demo-a", "DEMO-SPONSOR-A", "联调机构 A", "SPONSOR");
        createOrganization("org-demo-b", "DEMO-SPONSOR-B", "联调机构 B", "SPONSOR");
        createOrganization("org-demo-internal", "DEMO-EXCHANGE", "联调内部机构", "INTERNAL");
        createAccount("user-demo-a", "org-demo-a", "demo-reviewer-a", "联调用户 A", "EXTERNAL", passwordA);
        createAccount("user-demo-b", "org-demo-b", "demo-reviewer-b", "联调用户 B", "EXTERNAL", passwordB);
        createAccount("user-demo-internal", "org-demo-internal", "demo-reviewer-internal", "联调审核员", "INTERNAL",
                passwordInternal);

        LocalDate today = now.toInstant(ZoneOffset.UTC).atZone(SHANGHAI).toLocalDate();
        createProject("a1", "A1", "org-demo-a", today.minusDays(3), now);
        createProject("a2", "A2", "org-demo-a", today.minusDays(45), now);
        createProject("b1", "B1", "org-demo-b", today.minusDays(3), now);
        createProject("b2", "B2", "org-demo-b", today.minusDays(45), now);
    }

    private void createOrganization(String id, String code, String name, String kind) {
        jdbc.sql("""
                INSERT INTO organization (id, code, name, kind)
                SELECT ?, ?, ?, ?
                WHERE NOT EXISTS (SELECT 1 FROM organization WHERE id = ?)
                """).params(id, code, name, kind, id).update();
    }

    private void createAccount(String id, String organization, String username, String displayName, String role,
                               String password) {
        boolean exists = jdbc.sql("SELECT EXISTS(SELECT 1 FROM app_user WHERE id = ?)")
                .param(id).query(Boolean.class).single();
        if (exists) {
            return;
        }
        if (password.length() < 16 || password.getBytes(StandardCharsets.UTF_8).length > 72
                || password.indexOf('\0') >= 0) {
            throw new IllegalArgumentException("The local demo passwords must be at least 16 characters and at most 72 bytes.");
        }
        jdbc.sql("""
                INSERT INTO app_user (id, organization_id, username, display_name, password_hash, role)
                VALUES (?, ?, ?, ?, ?, ?)
                """).params(id, organization, username, displayName, passwords.encode(password), role).update();
    }

    private void createProject(String key, String label, String organization, LocalDate accepted,
                               LocalDateTime now) {
        String projectId = "project-demo-" + key;
        String phaseId = "phase-demo-" + key;
        int inserted = jdbc.sql("""
                INSERT INTO project (id, organization_id, code, name, issuer)
                SELECT ?, ?, ?, ?, ?
                WHERE NOT EXISTS (SELECT 1 FROM project WHERE id = ?)
                """).params(projectId, organization, "DEMO-" + label, "联调项目 " + label, "示例发行人 " + label,
                        projectId).update();
        if (inserted == 0) {
            return;
        }

        LocalDateTime opens = LocalDateTime.ofInstant(accepted.atTime(9, 0).atZone(SHANGHAI).toInstant(), ZoneOffset.UTC);
        LocalDateTime closes = calendar.cutoff(opens, CALENDAR);
        jdbc.sql("""
                INSERT INTO project_phase (id, project_id, phase, calendar_version, workday_count, opens_at, closes_at, closed_at)
                VALUES (:id, :project, 'ACCEPTANCE', :calendar, :days, :opens, :closes, :closed)
                """).param("id", phaseId).param("project", projectId).param("calendar", CALENDAR).param("days", calendar.days())
                .param("opens", opens).param("closes", closes)
                .param("closed", closes.isAfter(now) ? null : closes, java.sql.Types.TIMESTAMP).update();
        jdbc.sql("UPDATE project SET current_phase_id = ? WHERE id = ?").params(phaseId, projectId).update();
    }
}
