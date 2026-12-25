-- +goose Up
-- +goose StatementBegin

-- Posts queued to publish to a channel at a future time (fired by an asynq task).
CREATE TABLE scheduled_posts (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    channel_id   UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    author_id    UUID REFERENCES users(id) ON DELETE SET NULL,
    body         TEXT NOT NULL DEFAULT '',
    file_id      UUID REFERENCES files(id) ON DELETE SET NULL,
    scheduled_at TIMESTAMPTZ NOT NULL,
    status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','published','canceled')),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_scheduled_posts_channel ON scheduled_posts(channel_id, status, scheduled_at);

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS scheduled_posts;
-- +goose StatementEnd
