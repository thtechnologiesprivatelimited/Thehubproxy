-- +goose Up
-- +goose StatementBegin

-- Admin audit trail for a channel ("Recent Actions"): who did what, when.
-- action is a short code (delete_post, promote, demote, ban, unban, settings,
-- approve, reject); target is a human-readable label (post excerpt / user name).
CREATE TABLE channel_admin_log (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    channel_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    actor_id   UUID REFERENCES users(id) ON DELETE SET NULL,
    action     TEXT NOT NULL,
    target     TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_channel_admin_log ON channel_admin_log(channel_id, created_at DESC);

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin

DROP TABLE IF EXISTS channel_admin_log;

-- +goose StatementEnd
