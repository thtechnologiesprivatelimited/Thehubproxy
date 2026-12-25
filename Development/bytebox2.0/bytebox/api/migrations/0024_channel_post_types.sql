-- +goose Up
-- +goose StatementBegin

-- Rich channel post types (Telegram-style attach panel): location, poll, contact.
-- `kind` discriminates the post; `meta` holds the type-specific payload as JSON.
ALTER TABLE channel_posts ADD COLUMN kind TEXT NOT NULL DEFAULT 'text';
ALTER TABLE channel_posts ADD COLUMN meta JSONB;

-- Per-user poll votes (one vote per subscriber per poll post).
CREATE TABLE channel_poll_votes (
    post_id      UUID NOT NULL REFERENCES channel_posts(id) ON DELETE CASCADE,
    user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    option_index INT  NOT NULL,
    PRIMARY KEY (post_id, user_id)
);

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin

DROP TABLE IF EXISTS channel_poll_votes;
ALTER TABLE channel_posts DROP COLUMN meta;
ALTER TABLE channel_posts DROP COLUMN kind;

-- +goose StatementEnd
