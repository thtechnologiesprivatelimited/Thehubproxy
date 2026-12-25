-- +goose Up
-- +goose StatementBegin
-- Telegram-style "Saved Messages": a self-conversation (only the owner) used as
-- a personal notes/files space. Adds 'saved' to the conversation kinds.
ALTER TABLE conversations DROP CONSTRAINT conversations_kind_check;
ALTER TABLE conversations ADD CONSTRAINT conversations_kind_check CHECK (kind IN ('direct','group','saved'));
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE conversations DROP CONSTRAINT conversations_kind_check;
ALTER TABLE conversations ADD CONSTRAINT conversations_kind_check CHECK (kind IN ('direct','group'));
-- +goose StatementEnd
