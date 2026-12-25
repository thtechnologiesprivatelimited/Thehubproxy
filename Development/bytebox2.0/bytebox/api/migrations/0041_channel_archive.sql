-- +goose Up
-- +goose StatementBegin

-- Per-subscriber channel archive (mirrors conversation_members.archived_at).
-- A channel the caller archived is hidden from the main channels list and moved
-- to "Archived Channels"; NULL = active.
ALTER TABLE channel_members ADD COLUMN archived_at TIMESTAMPTZ;

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin

ALTER TABLE channel_members DROP COLUMN archived_at;

-- +goose StatementEnd
