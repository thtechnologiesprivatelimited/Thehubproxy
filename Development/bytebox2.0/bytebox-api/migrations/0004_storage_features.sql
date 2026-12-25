-- +goose Up
-- +goose StatementBegin

-- Storage-product completion: referrals, in-app notification inbox, and an
-- avatar-blob pointer. File/folder ops, trash retention, search, and share
-- controls reuse columns that already exist in 0001 — no schema change needed.

-- ── Referral program ─────────────────────────────────────────────────────────
-- Each user gets a shareable code; redeeming it at signup rewards both parties
-- with bonus storage. referred_by records the inviter for that account.
ALTER TABLE users
    ADD COLUMN referral_code TEXT UNIQUE,
    ADD COLUMN referred_by   UUID REFERENCES users(id),
    ADD COLUMN avatar_blob   TEXT REFERENCES blobs(sha256);  -- uploaded avatar (deduped blob)

CREATE TABLE referrals (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    inviter_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    invitee_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reward_bytes BIGINT NOT NULL DEFAULT 0,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (invitee_id)                                       -- a user is referred at most once
);
CREATE INDEX idx_referrals_inviter ON referrals(inviter_id);

-- ── In-app notification inbox ────────────────────────────────────────────────
-- The durable history shown in the app's notification center. FCM push remains
-- the delivery channel; these rows are the persistent feed.
CREATE TABLE notifications (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind       TEXT NOT NULL DEFAULT 'info'
               CHECK (kind IN ('info','upload','share','storage','referral','system')),
    title      TEXT NOT NULL,
    body       TEXT NOT NULL DEFAULT '',
    link       TEXT,                                          -- optional in-app deep link
    read_at    TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_notifications_user_created ON notifications(user_id, created_at DESC);

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS notifications;
DROP TABLE IF EXISTS referrals;
ALTER TABLE users
    DROP COLUMN IF EXISTS avatar_blob,
    DROP COLUMN IF EXISTS referred_by,
    DROP COLUMN IF EXISTS referral_code;
-- +goose StatementEnd
