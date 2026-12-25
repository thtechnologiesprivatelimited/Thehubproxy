-- +goose Up
-- +goose StatementBegin

-- Per-user privacy controls. A missing row means all-defaults (everyone /
-- receipts on / discoverable), so existing users behave as before.
CREATE TABLE user_privacy (
    user_id            UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    last_seen          TEXT NOT NULL DEFAULT 'everyone' CHECK (last_seen IN ('everyone','contacts','nobody')),
    online_status      TEXT NOT NULL DEFAULT 'everyone' CHECK (online_status IN ('everyone','contacts','nobody')),
    profile_photo      TEXT NOT NULL DEFAULT 'everyone' CHECK (profile_photo IN ('everyone','contacts','nobody')),
    read_receipts      BOOLEAN NOT NULL DEFAULT true,
    phone_discoverable BOOLEAN NOT NULL DEFAULT true,
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS user_privacy;
-- +goose StatementEnd
