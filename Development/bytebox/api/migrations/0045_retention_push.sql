-- +goose Up
-- +goose StatementBegin

-- Retention pushes: a recurring "come back and watch something" nudge that
-- deep-links into the Channels tab. Cadence is per-user and randomised (default
-- every 1-3h) rather than a fixed cron, so the fan-out is naturally staggered
-- and the notification doesn't arrive at the same predictable minute every day.
--
-- One row per user holds that user's own schedule. next_push_at is rolled
-- forward at claim time (see ClaimDueRetentionPushes), which is what makes the
-- sweep crash-safe and safe to run from more than one worker: a claimed user is
-- already rescheduled before the FCM call is attempted, so a mid-sweep restart
-- can never double-send.
CREATE TABLE retention_push_state (
    user_id      UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    enabled      BOOLEAN NOT NULL DEFAULT TRUE,   -- per-user opt-out (Settings toggle)
    next_push_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_push_at TIMESTAMPTZ,
    last_variant INT NOT NULL DEFAULT -1,          -- index into the copy pool; rotated so the same line never repeats back-to-back
    sent_on      DATE,                             -- local date sent_today counts against
    sent_today   INT NOT NULL DEFAULT 0,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Partial index matching the sweep's WHERE: only enabled rows are ever claimed.
CREATE INDEX idx_retention_due ON retention_push_state (next_push_at) WHERE enabled;

-- Enrol every existing active user, spread randomly across the next 3 hours so
-- the first sweep after deploy is not one simultaneous burst to the whole base.
INSERT INTO retention_push_state (user_id, next_push_at)
SELECT id, now() + (random() * interval '3 hours')
FROM users
WHERE status = 'active'
ON CONFLICT (user_id) DO NOTHING;

-- Live controls on the existing singleton config row, so cadence and the kill
-- switch are changeable from the admin surface without an API redeploy.
-- Ships DISABLED: deploying this migration changes nothing until it's flipped on.
ALTER TABLE app_config
    ADD COLUMN retention_push_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN retention_min_minutes  INT     NOT NULL DEFAULT 60,   -- floor of the random gap
    ADD COLUMN retention_max_minutes  INT     NOT NULL DEFAULT 180,  -- ceiling of the random gap
    ADD COLUMN retention_daily_cap    INT     NOT NULL DEFAULT 8,    -- hard per-user per-day ceiling
    ADD COLUMN retention_quiet_start  INT     NOT NULL DEFAULT 23,   -- local hour, inclusive: no pushes from here
    ADD COLUMN retention_quiet_end    INT     NOT NULL DEFAULT 8,    -- local hour, exclusive: pushes resume here
    ADD COLUMN retention_timezone     TEXT    NOT NULL DEFAULT 'Asia/Kolkata';

-- +goose StatementEnd

-- +goose StatementBegin

-- Maps a candidate send time onto a slot that respects quiet hours. Rather than
-- pausing the sweep overnight (which would pile up a backlog and then fire it
-- all at once when the window reopens), a candidate that lands inside the quiet
-- window is moved forward to the reopening hour plus up to 2h of jitter. That
-- keeps next_push_at outside the quiet window at all times, so no backlog can
-- form. q_start = q_end disables the quiet window entirely.
CREATE FUNCTION retention_next_slot(cand TIMESTAMPTZ, tz TEXT, q_start INT, q_end INT)
RETURNS TIMESTAMPTZ AS $$
DECLARE
    local_day TIMESTAMP;
    h         INT;
    quiet     BOOLEAN;
    resume    TIMESTAMPTZ;
BEGIN
    IF q_start = q_end THEN
        RETURN cand;
    END IF;
    h := EXTRACT(hour FROM cand AT TIME ZONE tz)::int;
    IF q_start > q_end THEN
        quiet := (h >= q_start OR h < q_end);   -- window wraps midnight, e.g. 23 -> 8
    ELSE
        quiet := (h >= q_start AND h < q_end);  -- window inside one day, e.g. 2 -> 6
    END IF;
    IF NOT quiet THEN
        RETURN cand;
    END IF;
    local_day := date_trunc('day', cand AT TIME ZONE tz);
    resume := (local_day + make_interval(hours => q_end)) AT TIME ZONE tz;
    IF resume <= cand THEN
        resume := (local_day + make_interval(hours => q_end) + interval '1 day') AT TIME ZONE tz;
    END IF;
    RETURN resume + make_interval(mins => floor(random() * 120)::int);
END;
$$ LANGUAGE plpgsql VOLATILE;

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin

DROP FUNCTION IF EXISTS retention_next_slot(TIMESTAMPTZ, TEXT, INT, INT);

ALTER TABLE app_config
    DROP COLUMN retention_push_enabled,
    DROP COLUMN retention_min_minutes,
    DROP COLUMN retention_max_minutes,
    DROP COLUMN retention_daily_cap,
    DROP COLUMN retention_quiet_start,
    DROP COLUMN retention_quiet_end,
    DROP COLUMN retention_timezone;

DROP TABLE IF EXISTS retention_push_state;

-- +goose StatementEnd
