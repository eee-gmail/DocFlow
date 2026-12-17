ALTER TABLE file_record
    ADD COLUMN archived_at DATETIME(6) NULL,
    ADD COLUMN return_of_file_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
    ADD COLUMN returned_at DATETIME(6) NULL,
    ADD COLUMN returned_by CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
    ADD COLUMN return_reason VARCHAR(200) NULL,
    ADD CONSTRAINT fk_file_return_original FOREIGN KEY (phase_id, return_of_file_id) REFERENCES file_record (phase_id, id),
    ADD CONSTRAINT fk_file_return_reviewer FOREIGN KEY (returned_by) REFERENCES app_user (id),
    ADD KEY idx_file_visible (phase_id, archived_at, deleted_at, updated_at, id);

ALTER TABLE audit_log
    ADD COLUMN draft_file_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
    ADD COLUMN original_version BIGINT UNSIGNED NULL,
    ADD COLUMN reason VARCHAR(200) NULL,
    ADD COLUMN closes_at DATETIME(6) NULL,
    ADD COLUMN effective_closes_at DATETIME(6) NULL;
