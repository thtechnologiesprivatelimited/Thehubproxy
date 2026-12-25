-- +goose Up
-- +goose StatementBegin

-- The fixed "ByteBox" system account that OWNS every video ingested by the
-- TeraBox converter bot. quota_bytes = -1 => unlimited (withinQuota always
-- passes); the ingest path also bypasses the quota check explicitly. Kept as a
-- real users row so files/shares FKs and the public share page ("owner_name")
-- resolve exactly like any other account.
-- Bare ON CONFLICT DO NOTHING (no arbiter) so a pre-existing collision on ANY
-- unique column (id, email, or the 'bytebox' username) is a harmless no-op — a
-- targeted ON CONFLICT (id) would let a username/email collision raise
-- unique_violation and abort the whole migration (and with it the deploy).
INSERT INTO users (id, email, display_name, username, plan, quota_bytes, used_bytes, status, email_verified)
VALUES ('00000000-0000-0000-0000-0000000b0b00', 'system+bytebox@bytebox.internal',
        'ByteBox', 'bytebox_system', 'free', -1, 0, 'active', TRUE)
ON CONFLICT DO NOTHING;

-- One row per ingest request: the idempotency + status ledger the bot polls and
-- the worker drives. Written via raw pgx (not sqlc) so no codegen step is needed.
CREATE TABLE terabox_ingest_jobs (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    surl         TEXT NOT NULL,                 -- normalized share token
    fs_id        TEXT,                          -- specific file within the share (NULL = root/first)
    source_url   TEXT NOT NULL,                 -- the original share link the user pasted
    status       TEXT NOT NULL DEFAULT 'queued'
                 CHECK (status IN ('queued','resolving','downloading','processing','ready','failed')),
    file_id      UUID REFERENCES files(id) ON DELETE SET NULL,
    share_token  TEXT,
    error_code   TEXT,
    tg_chat_id   BIGINT,                        -- Telegram chat to notify on completion
    tg_msg_id    BIGINT,                        -- the "Resolving…" status message to edit
    attempts     INT NOT NULL DEFAULT 0,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Collapse duplicate pastes of the same share onto ONE job.
CREATE UNIQUE INDEX ux_terabox_jobs_surl_fsid
    ON terabox_ingest_jobs (surl, COALESCE(fs_id, ''));

-- Source-hash dedup: the same TeraBox file (by its md5, or a surl:fs_id:size
-- fallback) maps to an already-stored blob, so it is never downloaded twice.
CREATE TABLE terabox_ingest_dedup (
    terabox_key  TEXT PRIMARY KEY,              -- terabox md5, or "surl:fs_id:size"
    blob_sha256  TEXT NOT NULL REFERENCES blobs(sha256),
    file_id      UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS terabox_ingest_dedup;
DROP TABLE IF EXISTS terabox_ingest_jobs;
DELETE FROM users WHERE id = '00000000-0000-0000-0000-0000000b0b00';
-- +goose StatementEnd
