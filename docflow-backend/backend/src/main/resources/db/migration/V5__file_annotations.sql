-- Positions are fractions of the rendered page. Replies stay on the original revision.
CREATE TABLE file_annotation (
    id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    file_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    parent_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
    user_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    author_role ENUM('INTERNAL', 'EXTERNAL') NOT NULL,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    body VARCHAR(1000) NOT NULL,
    page_no INT UNSIGNED NULL,
    excerpt VARCHAR(500) NULL,
    pos_x DOUBLE NULL,
    pos_y DOUBLE NULL,
    resolved BOOLEAN NOT NULL DEFAULT FALSE,
    PRIMARY KEY (id),
    UNIQUE KEY uq_annotation_file (file_id, id),
    KEY ix_annotation_parent (file_id, parent_id, created_at),
    CONSTRAINT fk_annotation_file FOREIGN KEY (file_id) REFERENCES file_record (id),
    CONSTRAINT fk_annotation_root FOREIGN KEY (file_id, parent_id) REFERENCES file_annotation (file_id, id),
    CONSTRAINT fk_annotation_user FOREIGN KEY (user_id) REFERENCES app_user (id),
    CONSTRAINT ck_annotation_kind CHECK (
        (parent_id IS NULL AND author_role = 'INTERNAL' AND page_no IS NOT NULL AND page_no > 0)
        OR (parent_id IS NOT NULL AND page_no IS NULL AND excerpt IS NULL AND pos_x IS NULL AND NOT resolved)
    ),
    CONSTRAINT ck_annotation_position CHECK (
        (pos_x IS NULL AND pos_y IS NULL)
        OR (pos_x IS NOT NULL AND pos_y IS NOT NULL AND pos_x BETWEEN 0 AND 1 AND pos_y BETWEEN 0 AND 1)
    )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
