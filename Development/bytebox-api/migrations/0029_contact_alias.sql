-- +goose Up
-- +goose StatementBegin

-- Telegram-style saved contact names: the name I gave this contact (from my
-- phone book during contact sync, or the Add Contact form). NULL means "no
-- saved name" — clients fall back to the peer's own display_name.
ALTER TABLE relationships ADD COLUMN alias TEXT;

-- Contact sync matches registered users by phone in bulk.
CREATE INDEX IF NOT EXISTS idx_users_phone ON users(phone) WHERE phone IS NOT NULL;

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE relationships DROP COLUMN IF EXISTS alias;
DROP INDEX IF EXISTS idx_users_phone;
-- +goose StatementEnd
