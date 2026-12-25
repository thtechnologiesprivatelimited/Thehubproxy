-- +goose Up
-- +goose StatementBegin

-- Emoji reactions on chat messages and channel posts. (x_id, user_id, emoji) is
-- the PK, so a user may add several distinct emojis; re-reacting the same emoji
-- toggles it off.
CREATE TABLE message_reactions (
    message_id UUID NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    emoji      TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (message_id, user_id, emoji)
);
CREATE INDEX idx_message_reactions_msg ON message_reactions(message_id);

CREATE TABLE post_reactions (
    post_id    UUID NOT NULL REFERENCES channel_posts(id) ON DELETE CASCADE,
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    emoji      TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (post_id, user_id, emoji)
);
CREATE INDEX idx_post_reactions_post ON post_reactions(post_id);

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS post_reactions;
DROP TABLE IF EXISTS message_reactions;
-- +goose StatementEnd
