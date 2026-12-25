-- +goose Up
-- One-time storage bonus for enabling notifications. A row here means the
-- account has claimed it — the PRIMARY KEY is the whole idempotency story:
-- the claim endpoint INSERTs ON CONFLICT DO NOTHING, and only an actual
-- insert grants quota, so replays and races cannot double-pay.
CREATE TABLE push_optin_bonus (
    user_id       UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    bytes_granted BIGINT NOT NULL,
    granted_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- +goose Down
DROP TABLE push_optin_bonus;
