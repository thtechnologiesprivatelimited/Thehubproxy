-- +goose Up
-- +goose StatementBegin
-- Derived video assets produced by the transcode worker (poster thumbnail, a
-- short teaser clip for the public share wall, and a web-friendly stream copy).
-- Keyed off the file; stored in object storage under media/<file_id>/.
ALTER TABLE files
    ADD COLUMN poster_key  TEXT,
    ADD COLUMN teaser_key  TEXT,
    ADD COLUMN stream_key  TEXT,
    ADD COLUMN duration_s  DOUBLE PRECISION NOT NULL DEFAULT 0;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE files
    DROP COLUMN poster_key,
    DROP COLUMN teaser_key,
    DROP COLUMN stream_key,
    DROP COLUMN duration_s;
-- +goose StatementEnd
