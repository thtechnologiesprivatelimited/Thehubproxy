-- +goose Up
-- +goose StatementBegin

-- Per-subscriber notification mute (Telegram-style "manage notifications").
-- When true, the subscriber still receives realtime posts but no push notify.
ALTER TABLE channel_members ADD COLUMN muted BOOLEAN NOT NULL DEFAULT false;

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin

ALTER TABLE channel_members DROP COLUMN muted;

-- +goose StatementEnd
