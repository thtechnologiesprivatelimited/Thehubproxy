-- +goose Up
-- +goose StatementBegin

-- Restrict Saving Content (Telegram-style): when on, plain subscribers can't
-- download, forward, or share a channel's media — they can still VIEW it inline.
-- Owners/admins are exempt. Enforced server-side (download + share endpoints)
-- in addition to the client hiding the buttons.
ALTER TABLE channels ADD COLUMN restrict_sharing BOOLEAN NOT NULL DEFAULT false;

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE channels DROP COLUMN IF EXISTS restrict_sharing;
-- +goose StatementEnd
