-- +goose Up
-- +goose StatementBegin

-- ── Chat: 1:1 + group conversations with monotonic per-conversation seq ─────────
CREATE TABLE conversations (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    kind            TEXT NOT NULL CHECK (kind IN ('direct','group')),
    title           TEXT,                                  -- group title (NULL for direct)
    created_by      UUID REFERENCES users(id) ON DELETE SET NULL,
    msg_seq         BIGINT NOT NULL DEFAULT 0,             -- last assigned message seq (row-locked on send)
    last_message_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE conversation_members (
    conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role            TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner','admin','member')),
    last_read_seq   BIGINT NOT NULL DEFAULT 0,
    joined_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (conversation_id, user_id)
);
CREATE INDEX idx_conv_members_user ON conversation_members(user_id);

CREATE TABLE messages (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    sender_id       UUID REFERENCES users(id) ON DELETE SET NULL,
    seq             BIGINT NOT NULL,                       -- monotonic per conversation
    body            TEXT NOT NULL DEFAULT '',
    file_id         UUID REFERENCES files(id) ON DELETE SET NULL,  -- optional attachment (reuses blob pipeline)
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (conversation_id, seq)
);
CREATE INDEX idx_messages_conv_seq ON messages(conversation_id, seq DESC);

-- ── Channels: broadcast (one-to-many), public/private ──────────────────────────
CREATE TABLE channels (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    handle           TEXT UNIQUE,                          -- public slug (NULL for private)
    title            TEXT NOT NULL,
    about            TEXT NOT NULL DEFAULT '',
    visibility       TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','private')),
    post_seq         BIGINT NOT NULL DEFAULT 0,
    subscriber_count BIGINT NOT NULL DEFAULT 0,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_channels_public ON channels(visibility, created_at DESC);

CREATE TABLE channel_members (
    channel_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role       TEXT NOT NULL DEFAULT 'subscriber' CHECK (role IN ('owner','admin','subscriber')),
    joined_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (channel_id, user_id)
);
CREATE INDEX idx_channel_members_user ON channel_members(user_id);

CREATE TABLE channel_posts (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    channel_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    author_id  UUID REFERENCES users(id) ON DELETE SET NULL,
    seq        BIGINT NOT NULL,
    body       TEXT NOT NULL DEFAULT '',
    file_id    UUID REFERENCES files(id) ON DELETE SET NULL,
    view_count BIGINT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (channel_id, seq)
);
CREATE INDEX idx_channel_posts_seq ON channel_posts(channel_id, seq DESC);

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS channel_posts;
DROP TABLE IF EXISTS channel_members;
DROP TABLE IF EXISTS channels;
DROP TABLE IF EXISTS messages;
DROP TABLE IF EXISTS conversation_members;
DROP TABLE IF EXISTS conversations;
-- +goose StatementEnd
