-- +goose Up
-- +goose StatementBegin

-- Telegram-style auto-delete: posts older than this many seconds are purged by
-- the background sweep. 0 = off (keep forever).
ALTER TABLE channels ADD COLUMN auto_delete_seconds INT NOT NULL DEFAULT 0;

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE channels DROP COLUMN auto_delete_seconds;
-- +goose StatementEnd
