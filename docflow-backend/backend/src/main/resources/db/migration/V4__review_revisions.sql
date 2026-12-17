-- No physical object deletion. Existing submitted versions stay traceable.
ALTER TABLE file_record
 ADD logical_file_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin,
 ADD revision_no INT NOT NULL DEFAULT 1,
 ADD auto_submit_selected BOOLEAN NOT NULL DEFAULT FALSE,
 ADD pinned BOOLEAN NOT NULL DEFAULT FALSE,
 ADD review_status VARCHAR(24),
 ADD reviewed_at DATETIME(6), ADD reviewed_by VARCHAR(36), ADD review_comment VARCHAR(200),
 ADD submission_method VARCHAR(10),
 ADD KEY ix_logical_revision(logical_file_id,revision_no),
 ADD KEY ix_phase_digest(phase_id,sha256);
ALTER TABLE upload_task DROP INDEX uq_upload_result_file, ADD duplicate_flag BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE audit_log ADD source VARCHAR(10) NOT NULL DEFAULT 'SERVER',
 ADD task_id VARCHAR(128), ADD name VARCHAR(255), ADD bytes BIGINT;
CREATE TEMPORARY TABLE rc6_map AS
 SELECT id, FIRST_VALUE(id) OVER w AS lid, ROW_NUMBER() OVER w AS rev
 FROM file_record WINDOW w AS (PARTITION BY phase_id,CAST(COALESCE(relative_path,name) AS BINARY) ORDER BY created_at,id);
UPDATE file_record f JOIN rc6_map x ON x.id=f.id
 SET logical_file_id=x.lid, revision_no=x.rev, review_status=IF(state='SUBMITTED',
 IF(archived_at IS NOT NULL,'RETURNED',IF(return_of_file_id IS NULL,'PENDING_CHECK','PENDING_RECHECK')),NULL),
 submission_method=IF(state='SUBMITTED',IF(EXISTS(SELECT 1 FROM audit_log a WHERE a.file_id=f.id AND a.action='AUTO_SUBMIT' AND a.result='SUCCESS'),'AUTO','MANUAL'),NULL),
 f.updated_at=f.updated_at;
DROP TEMPORARY TABLE rc6_map;
CREATE TEMPORARY TABLE rc6_current AS
 SELECT id, ROW_NUMBER() OVER(PARTITION BY logical_file_id ORDER BY (state='SUBMITTED') DESC, revision_no DESC) AS pos,
 MAX(state='SUBMITTED') OVER(PARTITION BY logical_file_id) AS locked
 FROM file_record WHERE archived_at IS NULL AND deleted_at IS NULL;
UPDATE file_record f JOIN rc6_current x ON x.id=f.id SET auto_submit_selected=(pos=1 AND locked=0),
 archived_at=IF(pos>1 AND locked=1,CURRENT_TIMESTAMP(6),NULL),f.updated_at=f.updated_at;
DROP TEMPORARY TABLE rc6_current;
