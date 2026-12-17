INSERT INTO calendar_version (id, effective_at) VALUES ('weekdays-v1', '2000-01-01 00:00:00');

ALTER TABLE file_record ADD INDEX idx_file_digest_size (sha256, size_bytes);
ALTER TABLE window_submit_candidate ADD INDEX idx_candidate_file_pending (file_id, version, status);
ALTER TABLE download_task ADD COLUMN build_token CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
    ADD COLUMN build_lease_until DATETIME(6) NULL;
