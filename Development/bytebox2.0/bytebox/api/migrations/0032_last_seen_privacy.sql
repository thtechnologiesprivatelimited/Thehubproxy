-- +goose Up
-- +goose StatementBegin

-- Feature 1: Last Seen & Online privacy — add Telegram's 4th mode
-- "my contacts except…" to the last_seen / online_status settings and a
-- per-user exception list.

-- Expand the allowed values. The 0016 inline CHECKs are auto-named
-- <table>_<column>_check; drop-if-exists keeps this resilient to naming.
ALTER TABLE user_privacy DROP CONSTRAINT IF EXISTS user_privacy_last_seen_check;
ALTER TABLE user_privacy ADD CONSTRAINT user_privacy_last_seen_check
    CHECK (last_seen IN ('everyone','contacts','contacts_except','nobody'));

ALTER TABLE user_privacy DROP CONSTRAINT IF EXISTS user_privacy_online_status_check;
ALTER TABLE user_privacy ADD CONSTRAINT user_privacy_online_status_check
    CHECK (online_status IN ('everyone','contacts','contacts_except','nobody'));

-- Per-user exclusion list for the "my contacts except…" mode (applies to both
-- last seen and online). PK gives O(1) membership checks; the reverse index
-- powers the batched "is the viewer excluded by these peers" fan-out used when
-- listing conversations.
CREATE TABLE last_seen_exceptions (
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    excluded_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, excluded_id),
    CHECK (user_id <> excluded_id)
);
CREATE INDEX idx_last_seen_exceptions_excluded ON last_seen_exceptions (excluded_id);

-- Feature 2 prep: resync the denormalised channel subscriber_count with reality
-- so the new capacity gate reads an accurate value (older non-transactional
-- joins could drift the counter). Going forward every join/leave keeps it exact.
UPDATE channels c SET subscriber_count = (
    SELECT count(*) FROM channel_members m WHERE m.channel_id = c.id
);

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS last_seen_exceptions;

ALTER TABLE user_privacy DROP CONSTRAINT IF EXISTS user_privacy_last_seen_check;
ALTER TABLE user_privacy ADD CONSTRAINT user_privacy_last_seen_check
    CHECK (last_seen IN ('everyone','contacts','nobody'));

ALTER TABLE user_privacy DROP CONSTRAINT IF EXISTS user_privacy_online_status_check;
ALTER TABLE user_privacy ADD CONSTRAINT user_privacy_online_status_check
    CHECK (online_status IN ('everyone','contacts','nobody'));
-- +goose StatementEnd
