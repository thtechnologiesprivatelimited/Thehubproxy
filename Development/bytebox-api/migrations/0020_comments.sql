-- +goose Up
-- +goose StatementBegin

-- Comments (discussion) on channel posts.
CREATE TABLE post_comments (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    post_id    UUID NOT NULL REFERENCES channel_posts(id) ON DELETE CASCADE,
    channel_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    author_id  UUID REFERENCES users(id) ON DELETE SET NULL,
    body       TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_post_comments_post ON post_comments(post_id, created_at);

ALTER TABLE channel_posts ADD COLUMN comment_count BIGINT NOT NULL DEFAULT 0;

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE channel_posts DROP COLUMN IF EXISTS comment_count;
DROP TABLE IF EXISTS post_comments;
-- +goose StatementEnd
