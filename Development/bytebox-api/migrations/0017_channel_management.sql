-- +goose Up
-- +goose StatementBegin

ALTER TABLE channel_posts
    ADD COLUMN pinned      BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN share_count BIGINT  NOT NULL DEFAULT 0;

-- Self-service invite links for channels (the only way to join a private one).
CREATE TABLE channel_invites (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    channel_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    token      TEXT NOT NULL UNIQUE,
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    max_uses   INT NOT NULL DEFAULT 0,   -- 0 = unlimited
    uses       INT NOT NULL DEFAULT 0,
    expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_channel_invites_channel ON channel_invites(channel_id);

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS channel_invites;
ALTER TABLE channel_posts DROP COLUMN IF EXISTS pinned, DROP COLUMN IF EXISTS share_count;
-- +goose StatementEnd
