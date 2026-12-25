-- +goose Up
-- +goose StatementBegin

-- First-party analytics. No third-party tracker (the app's consent screen
-- promises "no trackers, ever") — everything here stays in our own Postgres.
-- Design: derive what we can from existing tables; this migration only adds the
-- few things existing data can't answer — activity (for DAU/retention), a small
-- event log (downloads + client funnels), and a nightly rollup cache.

-- last_active_at: the single highest-leverage column. Bumped (throttled) by the
-- auth middleware so DAU/MAU/retention are cheap. NULL = never seen since launch.
ALTER TABLE users ADD COLUMN last_active_at TIMESTAMPTZ;
CREATE INDEX idx_users_last_active ON users(last_active_at);

-- Per-user per-day activity. One row per active user per UTC day → the spine of
-- DAU/WAU/MAU and cohort retention. Tiny and append-mostly (ON CONFLICT DO NOTHING).
CREATE TABLE user_activity_daily (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day     DATE NOT NULL,
    PRIMARY KEY (user_id, day)
);
CREATE INDEX idx_user_activity_day ON user_activity_daily(day);

-- Lean append-only event log. We only write events that existing tables can't
-- answer: downloads/streams (recorded nowhere today) and a handful of client
-- funnel signals (onboarding / feature opens / upgrade intent). Raw rows are
-- pruned after the nightly rollup (default 90 days) so this never becomes a cost.
CREATE TABLE events (
    id         BIGSERIAL PRIMARY KEY,
    user_id    UUID REFERENCES users(id) ON DELETE SET NULL,
    name       TEXT NOT NULL,
    source     TEXT NOT NULL DEFAULT 'server' CHECK (source IN ('server','client')),
    props      JSONB NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    day        DATE NOT NULL DEFAULT (now() AT TIME ZONE 'UTC')::date
);
CREATE INDEX idx_events_name_created ON events(name, created_at);
CREATE INDEX idx_events_user_created ON events(user_id, created_at);
CREATE INDEX idx_events_day ON events(day);

-- Nightly rollup cache: one row per UTC day holding the whole day's aggregate
-- snapshot as JSONB (DAU, signups by method, activations, uploads/downloads by
-- kind, storage physical+logical, share-loop, etc.). The admin dashboard reads
-- ranges of this for fast trend charts; "right now" cards use live queries.
-- JSONB keeps the metric set flexible without a migration per new metric.
CREATE TABLE daily_metrics (
    day         DATE PRIMARY KEY,
    data        JSONB NOT NULL DEFAULT '{}',
    computed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS daily_metrics;
DROP TABLE IF EXISTS events;
DROP TABLE IF EXISTS user_activity_daily;
DROP INDEX IF EXISTS idx_users_last_active;
ALTER TABLE users DROP COLUMN IF EXISTS last_active_at;
-- +goose StatementEnd
