-- +goose Up
-- +goose StatementBegin

-- Rich direct-message / group types (Telegram-style attach panel), mirroring the
-- channel_posts rich types from 0024: location, poll, contact. `kind` discriminates
-- the message; `meta` holds the type-specific payload as JSON.
ALTER TABLE messages ADD COLUMN kind TEXT NOT NULL DEFAULT 'text';
ALTER TABLE messages ADD COLUMN meta JSONB;

-- Per-user poll votes on a poll message (one vote per member per poll).
CREATE TABLE message_poll_votes (
    message_id   UUID NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    option_index INT  NOT NULL,
    PRIMARY KEY (message_id, user_id)
);

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin

DROP TABLE IF EXISTS message_poll_votes;
ALTER TABLE messages DROP COLUMN meta;
ALTER TABLE messages DROP COLUMN kind;

-- +goose StatementEnd
