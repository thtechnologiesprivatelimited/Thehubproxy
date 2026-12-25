-- +goose Up
-- +goose StatementBegin

-- Trigram indexes so the unified global search (case-insensitive ILIKE '%q%'
-- substring match across channels, users, messages, and posts) stays fast.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS idx_channels_title_trgm  ON channels USING gin (title gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_channels_about_trgm  ON channels USING gin (about gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_channels_handle_trgm ON channels USING gin (handle gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_users_dname_trgm     ON users USING gin (display_name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_users_uname_trgm     ON users USING gin (username gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_messages_body_trgm   ON messages USING gin (body gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_cposts_body_trgm     ON channel_posts USING gin (body gin_trgm_ops);

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP INDEX IF EXISTS idx_cposts_body_trgm;
DROP INDEX IF EXISTS idx_messages_body_trgm;
DROP INDEX IF EXISTS idx_users_uname_trgm;
DROP INDEX IF EXISTS idx_users_dname_trgm;
DROP INDEX IF EXISTS idx_channels_handle_trgm;
DROP INDEX IF EXISTS idx_channels_about_trgm;
DROP INDEX IF EXISTS idx_channels_title_trgm;
-- +goose StatementEnd
