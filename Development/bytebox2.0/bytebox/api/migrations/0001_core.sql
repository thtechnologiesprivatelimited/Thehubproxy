-- +goose Up
-- +goose StatementBegin

-- ByteBox core schema.
-- Conventions (mirrors nilgiri-api): status/kind columns are TEXT + CHECK (not
-- native PG enums — sqlc-friendlier); money is integer paise; timestamps are
-- timestamptz; gen_random_uuid() is built in on PG13+.

-- ─────────────────────────────────────────────────────────────────────────────
-- Plans & identity
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE plans (
    id              TEXT PRIMARY KEY,                 -- 'free' | 'premium'
    name            TEXT NOT NULL,
    quota_bytes     BIGINT NOT NULL,                  -- displayed ceiling (-1 = "unlimited")
    max_file_bytes  BIGINT NOT NULL,                  -- per-file cap
    speed_unthrottled BOOLEAN NOT NULL DEFAULT FALSE, -- premium bypasses rate-limit
    price_inr       INTEGER NOT NULL DEFAULT 0,       -- paise / billing period
    features        JSONB NOT NULL DEFAULT '{}',
    sort_order      INTEGER NOT NULL DEFAULT 0,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE users (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email           TEXT UNIQUE,                      -- nullable: phone-only signups
    phone           TEXT UNIQUE,                      -- nullable: email-only signups
    password_hash   TEXT,                             -- nullable: social/OTP-only
    display_name    TEXT NOT NULL DEFAULT '',
    avatar_url      TEXT,
    plan            TEXT NOT NULL DEFAULT 'free' REFERENCES plans(id),
    quota_bytes     BIGINT NOT NULL DEFAULT 1099511627776,  -- 1 TiB displayed
    used_bytes      BIGINT NOT NULL DEFAULT 0,        -- logical bytes the user "sees"
    email_verified  BOOLEAN NOT NULL DEFAULT FALSE,
    phone_verified  BOOLEAN NOT NULL DEFAULT FALSE,
    status          TEXT NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active','suspended','deleted')),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Linked sign-in identities (one user ↔ many providers).
CREATE TABLE auth_identities (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider    TEXT NOT NULL CHECK (provider IN ('password','google','apple','phone')),
    subject     TEXT NOT NULL,                        -- provider's stable user id (sub / phone / email)
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (provider, subject)
);
CREATE INDEX idx_auth_identities_user ON auth_identities(user_id);

-- Refresh-token rotation + revocation (access tokens stay stateless JWTs).
CREATE TABLE refresh_tokens (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash  TEXT NOT NULL UNIQUE,                 -- sha256 of the opaque token
    user_agent  TEXT,
    expires_at  TIMESTAMPTZ NOT NULL,
    revoked_at  TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_refresh_tokens_user ON refresh_tokens(user_id);

-- ─────────────────────────────────────────────────────────────────────────────
-- Storage: content-addressed blobs + logical files in a folder tree
-- ─────────────────────────────────────────────────────────────────────────────

-- Physical, deduplicated storage. One row per unique content hash; many files
-- across many users can reference the same blob. refcount drives GC.
CREATE TABLE blobs (
    sha256          TEXT PRIMARY KEY,                 -- hex content hash = identity
    size_bytes      BIGINT NOT NULL,
    object_key      TEXT NOT NULL,                    -- key in object storage (R2/MinIO)
    storage_backend TEXT NOT NULL DEFAULT 's3',
    mime            TEXT NOT NULL DEFAULT 'application/octet-stream',
    refcount        BIGINT NOT NULL DEFAULT 0,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE folders (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    parent_id   UUID REFERENCES folders(id) ON DELETE CASCADE,  -- NULL = root
    name        TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    deleted_at  TIMESTAMPTZ                            -- recycle bin
);
CREATE INDEX idx_folders_owner_parent ON folders(owner_id, parent_id);

CREATE TABLE files (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    folder_id    UUID REFERENCES folders(id) ON DELETE SET NULL,
    name         TEXT NOT NULL,
    blob_sha256  TEXT REFERENCES blobs(sha256),       -- NULL while uploading
    size_bytes   BIGINT NOT NULL DEFAULT 0,           -- logical size shown to user
    kind         TEXT NOT NULL DEFAULT 'other'
                 CHECK (kind IN ('video','image','doc','audio','archive','other')),
    status       TEXT NOT NULL DEFAULT 'uploading'
                 CHECK (status IN ('uploading','processing','ready','failed')),
    starred      BOOLEAN NOT NULL DEFAULT FALSE,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    deleted_at   TIMESTAMPTZ                           -- recycle bin
);
CREATE INDEX idx_files_owner_folder ON files(owner_id, folder_id) WHERE deleted_at IS NULL;
CREATE INDEX idx_files_owner_created ON files(owner_id, created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX idx_files_blob ON files(blob_sha256);

-- HLS renditions produced by the transcode worker (one master + N quality rungs).
CREATE TABLE video_renditions (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    file_id       UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    label         TEXT NOT NULL CHECK (label IN ('master','360p','720p','1080p')),
    object_prefix TEXT NOT NULL,                       -- folder of .m3u8 + .ts in storage
    playlist_key  TEXT NOT NULL,
    poster_key    TEXT,
    duration_s    DOUBLE PRECISION NOT NULL DEFAULT 0,
    width         INTEGER NOT NULL DEFAULT 0,
    height        INTEGER NOT NULL DEFAULT 0,
    ready         BOOLEAN NOT NULL DEFAULT FALSE,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (file_id, label)
);

-- Mirror of in-flight tus uploads — lets us resume + show progress + run the
-- hash-first "instant upload" short-circuit.
CREATE TABLE upload_sessions (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    tus_id         TEXT UNIQUE,                        -- tusd upload id
    folder_id      UUID REFERENCES folders(id) ON DELETE SET NULL,
    file_name      TEXT NOT NULL,
    size_bytes     BIGINT NOT NULL DEFAULT 0,
    offset_bytes   BIGINT NOT NULL DEFAULT 0,
    claimed_sha256 TEXT,                               -- client-declared hash (instant-upload probe)
    status         TEXT NOT NULL DEFAULT 'active'
                   CHECK (status IN ('active','completed','aborted')),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at     TIMESTAMPTZ NOT NULL DEFAULT now() + interval '7 days'
);
CREATE INDEX idx_upload_sessions_owner ON upload_sessions(owner_id);

-- ─────────────────────────────────────────────────────────────────────────────
-- Sharing (the growth loop) + subscriptions
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE shares (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    file_id        UUID REFERENCES files(id) ON DELETE CASCADE,
    folder_id      UUID REFERENCES folders(id) ON DELETE CASCADE,
    token          TEXT NOT NULL UNIQUE,               -- random 128-bit url-safe
    password_hash  TEXT,                               -- optional gate
    permission     TEXT NOT NULL DEFAULT 'view'
                   CHECK (permission IN ('view','download')),
    expires_at     TIMESTAMPTZ,
    max_downloads  INTEGER,
    download_count INTEGER NOT NULL DEFAULT 0,
    view_count     INTEGER NOT NULL DEFAULT 0,
    save_count     INTEGER NOT NULL DEFAULT 0,         -- "save to my ByteBox" conversions
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    revoked_at     TIMESTAMPTZ,
    CHECK ((file_id IS NOT NULL) OR (folder_id IS NOT NULL))
);
CREATE INDEX idx_shares_owner ON shares(owner_id);

CREATE TABLE subscriptions (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id            UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    plan_id            TEXT NOT NULL REFERENCES plans(id),
    provider           TEXT NOT NULL CHECK (provider IN ('razorpay','apple','google')),
    external_id        TEXT,                            -- provider subscription id
    status             TEXT NOT NULL DEFAULT 'active'
                       CHECK (status IN ('active','past_due','canceled','expired')),
    current_period_end TIMESTAMPTZ,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_subscriptions_user ON subscriptions(user_id);
CREATE UNIQUE INDEX idx_subscriptions_provider_ext ON subscriptions(provider, external_id)
    WHERE external_id IS NOT NULL;

-- Seed the two launch plans. quota_bytes = -1 means "unlimited" (fair-use,
-- thin-provisioned). 1 TiB = 1099511627776; 4 GiB = 4294967296; 20 GiB = 21474836480.
INSERT INTO plans (id, name, quota_bytes, max_file_bytes, speed_unthrottled, price_inr, sort_order, features) VALUES
  ('free',    'Free',    1099511627776, 4294967296,  FALSE, 0,
   0, '{"ads": false, "video_quality": "1080p"}'),
  ('premium', 'Premium', -1,            21474836480, TRUE,  9900,
   1, '{"ads": false, "video_quality": "source", "unlimited": true, "priority_support": true}');

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS subscriptions;
DROP TABLE IF EXISTS shares;
DROP TABLE IF EXISTS upload_sessions;
DROP TABLE IF EXISTS video_renditions;
DROP TABLE IF EXISTS files;
DROP TABLE IF EXISTS folders;
DROP TABLE IF EXISTS blobs;
DROP TABLE IF EXISTS refresh_tokens;
DROP TABLE IF EXISTS auth_identities;
DROP TABLE IF EXISTS users;
DROP TABLE IF EXISTS plans;
-- +goose StatementEnd
