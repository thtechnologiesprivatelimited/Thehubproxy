-- +goose Up
-- +goose StatementBegin
-- Per-member mute for 1:1 / group conversations (Telegram-style "Mute" on the
-- user profile). Muted members still receive messages over realtime; they just
-- don't get a push notification.
ALTER TABLE conversation_members ADD COLUMN muted BOOLEAN NOT NULL DEFAULT false;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE conversation_members DROP COLUMN IF EXISTS muted;
-- +goose StatementEnd
