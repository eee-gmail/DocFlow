package com.docflow.backend.project;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Set;

import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

@Mapper
interface ProjectMapper {

    @Select("""
            <script>
            SELECT p.id, p.code, p.name, p.issuer, p.organization_id, ph.phase,
                   ph.opens_at, ph.closes_at, ph.closed_at, ph.calendar_version, p.version,
                   (SELECT MAX(g.expires_at)
                    FROM window_grant g
                    WHERE g.phase_id = ph.id AND g.scope = 'UPLOAD') AS grant_closes_at
            FROM project p
            JOIN project_phase ph ON ph.id = p.current_phase_id
            WHERE 1 = 1
            <if test="projectId != null"> AND p.id = #{projectId} </if>
            <if test="organizationId != null"> AND p.organization_id = #{organizationId} </if>
            ORDER BY p.code
            </script>
            """)
    List<ProjectRow> visibleProjects(@Param("projectId") String projectId,
                                     @Param("organizationId") String organizationId);

    @Select("""
            <script>
            SELECT calendar_version, local_date, is_workday
            FROM workday_override
            WHERE local_date &gt;= #{from} AND local_date &lt; #{until}
              AND calendar_version IN
                <foreach collection="versions" item="version" open="(" separator="," close=")">
                  #{version}
                </foreach>
            </script>
            """)
    List<WorkdayOverride> workdayOverrides(@Param("versions") Set<String> versions,
                                           @Param("from") LocalDate from, @Param("until") LocalDate until);

    @Select("""
            SELECT f.id, ph.project_id, f.name, ph.phase, f.size_bytes, f.media_type, f.sha256,
                   f.state, f.version, f.updated_at, f.uploader_id, f.relative_path, f.supersedes_file_id,
                   f.submitted_at, f.return_of_file_id, f.returned_at, f.returned_by, f.return_reason, f.logical_file_id,f.revision_no,f.auto_submit_selected,f.review_status,f.reviewed_by,f.reviewed_at,
                   f.review_comment,f.submission_method,IF(f.state='SUBMITTED' AND f.return_of_file_id IS NOT NULL,
                   f.sha256<>(SELECT o.sha256 FROM file_record o WHERE o.id=f.return_of_file_id),NULL) AS bytes_changed
            FROM project_phase ph
            JOIN file_record f ON f.phase_id = ph.id
            WHERE ph.project_id = #{projectId} AND f.deleted_at IS NULL AND f.archived_at IS NULL
            ORDER BY f.updated_at DESC, f.id DESC
            """)
    List<FileRow> files(String projectId);

    record ProjectRow(String id, String code, String name, String issuer, String organizationId, String phase,
                      LocalDateTime opensAt, LocalDateTime closesAt, LocalDateTime closedAt,
                      String calendarVersion, long version, LocalDateTime grantClosesAt) {
        LocalDateTime effectiveClosesAt() {
            return grantClosesAt != null && grantClosesAt.isAfter(closesAt) ? grantClosesAt : closesAt;
        }
    }

    record WorkdayOverride(String calendarVersion, LocalDate localDate, boolean workday) {}

    record FileRow(String id, String projectId, String name, String phase, long size, String contentType,
                   String sha256, String state, long version, LocalDateTime updatedAt, String uploaderId,
                   String relativePath, String supersedesFileId, LocalDateTime submittedAt, String returnOfFileId,
                   LocalDateTime returnedAt, String returnedBy, String returnReason,
                   String logicalFileId, int revisionNo, boolean autoSubmitSelected, String reviewStatus, String reviewedBy, LocalDateTime reviewedAt, String reviewComment, String submissionMethod, Boolean bytesChanged) {}
}
