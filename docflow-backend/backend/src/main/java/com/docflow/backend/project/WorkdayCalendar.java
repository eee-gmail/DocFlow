package com.docflow.backend.project;

import java.time.*;
import java.util.Map;
import java.util.stream.Collectors;
import java.util.Set;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;

@Component
public class WorkdayCalendar {

    private static final ZoneId SHANGHAI = ZoneId.of("Asia/Shanghai");
    private final JdbcClient db;
    private final ProjectMapper mapper;
    private final int days;

    WorkdayCalendar(JdbcClient db, ProjectMapper mapper, @Value("${docflow.workday-count:20}") int days) {
        if (days < 1 || days > 366) {
            throw new IllegalArgumentException("docflow.workday-count must be between 1 and 366");
        }
        this.db = db;
        this.mapper = mapper;
        this.days = days;
    }

    public String active(LocalDateTime now) {
        return db.sql("""
                SELECT id FROM calendar_version WHERE effective_at <= ?
                ORDER BY effective_at DESC, id DESC LIMIT 1
                """).param(now).query(String.class).single();
    }

    public int days() {
        return days;
    }

    public LocalDateTime cutoff(LocalDateTime opens, String version) {
        LocalDate first = businessDate(opens).plusDays(1);
        Map<LocalDate, Boolean> overrides = mapper.workdayOverrides(Set.of(version), first, LocalDate.of(9999, 12, 31))
                .stream().collect(Collectors.toMap(ProjectMapper.WorkdayOverride::localDate,
                        ProjectMapper.WorkdayOverride::workday));
        LocalDate day = first;
        int workdays = 0;
        while (workdays < days) {
            if (overrides.getOrDefault(day, weekday(day))) {
                workdays++;
            }
            day = day.plusDays(1);
        }
        return LocalDateTime.ofInstant(day.atStartOfDay(SHANGHAI).toInstant(), ZoneOffset.UTC);
    }

    static LocalDate businessDate(LocalDateTime utc) {
        return utc.toInstant(ZoneOffset.UTC).atZone(SHANGHAI).toLocalDate();
    }

    static boolean weekday(LocalDate date) {
        return date.getDayOfWeek().getValue() <= 5;
    }
}
