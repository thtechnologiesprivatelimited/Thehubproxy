-- +goose Up
-- +goose StatementBegin

-- Public @handle for a user. Nullable (legacy accounts have none until they set
-- one), unique, lowercase alphanumeric + underscore, 3–20 chars.
ALTER TABLE users ADD COLUMN username TEXT;
ALTER TABLE users ADD CONSTRAINT users_username_format
    CHECK (username IS NULL OR username ~ '^[a-z0-9_]{3,20}$');
CREATE UNIQUE INDEX users_username_unique ON users (username) WHERE username IS NOT NULL;

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin

DROP INDEX IF EXISTS users_username_unique;
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_username_format;
ALTER TABLE users DROP COLUMN IF EXISTS username;

-- +goose StatementEnd
