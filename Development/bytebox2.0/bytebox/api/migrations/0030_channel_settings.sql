-- +goose Up
-- +goose StatementBegin

-- F3 Channel Settings: moderation + permission controls.

-- join_approval: public channels can gate subscribing behind admin approval.
-- comments_enabled: channel-wide comments switch (posts keep their threads,
-- creating new comments is blocked while off).
ALTER TABLE channels ADD COLUMN join_approval    BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE channels ADD COLUMN comments_enabled BOOLEAN NOT NULL DEFAULT true;

-- Per-admin permission flags (role='admin' only; owners implicitly hold all).
-- NULL means legacy/all-true so existing admins keep working. Shape:
-- {"post":bool,"edit":bool,"delete":bool,"invite":bool,"members":bool}
ALTER TABLE channel_members ADD COLUMN perms JSONB;

-- Banned users: the membership row is DELETED on ban (so every existing
-- membership/authorization check just works); this table blocks re-joining.
CREATE TABLE channel_bans (
    channel_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    banned_by  UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (channel_id, user_id)
);

-- Pending join requests for approval-gated channels.
CREATE TABLE channel_join_requests (
    channel_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (channel_id, user_id)
);

-- Report a whole channel (user_reports already handles users + messages).
ALTER TABLE user_reports ADD COLUMN target_channel_id UUID REFERENCES channels(id) ON DELETE SET NULL;

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
ALTER TABLE user_reports DROP COLUMN IF EXISTS target_channel_id;
DROP TABLE IF EXISTS channel_join_requests;
DROP TABLE IF EXISTS channel_bans;
ALTER TABLE channel_members DROP COLUMN IF EXISTS perms;
ALTER TABLE channels DROP COLUMN IF EXISTS comments_enabled;
ALTER TABLE channels DROP COLUMN IF EXISTS join_approval;
-- +goose StatementEnd
