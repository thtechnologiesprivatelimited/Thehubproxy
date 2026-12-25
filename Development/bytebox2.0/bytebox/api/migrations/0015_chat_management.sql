-- +goose Up
-- +goose StatementBegin

-- Per-user pin + archive for conversations (each member controls their own view,
-- WhatsApp/Telegram-style). NULL = not pinned / not archived.
ALTER TABLE conversation_members
    ADD COLUMN pinned_at   TIMESTAMPTZ,
    ADD COLUMN archived_at TIMESTAMPTZ;

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE conversation_members
    DROP COLUMN IF EXISTS pinned_at,
    DROP COLUMN IF EXISTS archived_at;
-- +goose StatementEnd
