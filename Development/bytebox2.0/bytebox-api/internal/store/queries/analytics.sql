-- Analytics: activity tracking, the lean event log, and the nightly rollup
-- cache, plus the fixed-shape "right now" reads the admin dashboard uses live.
-- Dynamic aggregate reporting (date-range group-bys for the rollup) is done with
-- raw SQL in internal/analytics — sqlc only covers the stable shapes here.

-- ── Write path (activity + events + rollup) ─────────────────────────────────

-- name: TouchUserActive :exec
UPDATE users SET last_active_at = now() WHERE id = $1;

-- name: UpsertUserActivity :exec
INSERT INTO user_activity_daily (user_id, day) VALUES ($1, $2)
ON CONFLICT (user_id, day) DO NOTHING;

-- name: InsertEvent :exec
INSERT INTO events (user_id, name, source, props)
VALUES (sqlc.narg('user_id'), $1, $2, $3);

-- name: UpsertDailyMetric :exec
INSERT INTO daily_metrics (day, data, computed_at)
VALUES ($1, $2, now())
ON CONFLICT (day) DO UPDATE SET data = EXCLUDED.data, computed_at = now();

-- name: GetDailyMetricsRange :many
SELECT day, data FROM daily_metrics
WHERE day BETWEEN $1 AND $2
ORDER BY day;

-- name: PruneEvents :exec
DELETE FROM events WHERE created_at < $1;

-- ── Live "right now" reads (fixed shape) ────────────────────────────────────

-- name: CountActiveSince :one
-- DAU/WAU/MAU: distinct users with any activity on or after the given day.
SELECT count(DISTINCT user_id)::bigint FROM user_activity_daily WHERE day >= $1;

-- name: StorageTotals :one
-- Physical = deduped bytes actually stored on R2; logical = sum of live file
-- sizes (what users think they're using). Dedup savings = 1 - physical/logical.
SELECT
    (SELECT COALESCE(sum(size_bytes), 0)::bigint FROM blobs) AS physical_bytes,
    (SELECT COALESCE(sum(size_bytes), 0)::bigint FROM files WHERE deleted_at IS NULL) AS logical_bytes;

-- name: PlanDistribution :many
SELECT plan, count(*)::bigint AS users FROM users WHERE status = 'active' GROUP BY plan;

-- name: StorageByPlan :many
SELECT plan,
       count(*)::bigint AS users,
       COALESCE(sum(used_bytes), 0)::bigint AS bytes
FROM users WHERE status = 'active' GROUP BY plan;

-- name: RecycleOverhang :one
-- Soft-deleted bytes still occupying storage until the 30-day janitor GC.
SELECT COALESCE(sum(size_bytes), 0)::bigint AS bytes, count(*)::bigint AS files
FROM files WHERE deleted_at IS NOT NULL;

-- name: FileKindTotals :many
SELECT kind, count(*)::bigint AS files, COALESCE(sum(size_bytes), 0)::bigint AS bytes
FROM files WHERE deleted_at IS NULL GROUP BY kind ORDER BY bytes DESC;

-- name: ShareLoopTotals :one
SELECT COALESCE(sum(view_count), 0)::bigint AS views,
       COALESCE(sum(download_count), 0)::bigint AS downloads,
       COALESCE(sum(save_count), 0)::bigint AS saves
FROM shares;

-- name: ReferralTotals :one
SELECT count(*)::bigint AS referrals, COALESCE(sum(reward_bytes), 0)::bigint AS reward_bytes
FROM referrals;

-- name: TopUsersByStorage :many
SELECT id, display_name, email, plan, used_bytes, created_at, last_active_at
FROM users WHERE status = 'active'
ORDER BY used_bytes DESC LIMIT $1;

-- name: TopUsersByDownloadBytes :many
-- Bandwidth attribution from the event log over a window. user_id may be null
-- (event for a deleted user) — those are excluded by the join.
SELECT u.id, u.display_name, u.email, u.plan,
       COALESCE(sum((e.props->>'bytes')::bigint), 0)::bigint AS bytes,
       count(*)::bigint AS downloads
FROM events e JOIN users u ON u.id = e.user_id
WHERE e.name = 'file.downloaded' AND e.created_at >= $1
GROUP BY u.id, u.display_name, u.email, u.plan
ORDER BY bytes DESC LIMIT $2;

-- name: TopFilesByDownloads :many
SELECT (e.props->>'file_id') AS file_id,
       count(*)::bigint AS downloads,
       max(e.props->>'name') AS name,
       max(e.props->>'kind') AS kind
FROM events e
WHERE e.name = 'file.downloaded' AND e.created_at >= $1 AND e.props ? 'file_id'
GROUP BY e.props->>'file_id'
ORDER BY downloads DESC LIMIT $2;

-- name: IncrementPostView :exec
UPDATE channel_posts SET view_count = view_count + 1 WHERE id = $1;

-- name: UpgradeFunnel :one
-- Upgrade-intent funnel from the client events: distinct users at each stage
-- (pricing viewed → a plan selected → "Start Premium" tapped) over a window.
SELECT
    count(DISTINCT user_id) FILTER (WHERE name = 'pricing.viewed')::bigint AS viewed,
    count(DISTINCT user_id) FILTER (WHERE name = 'pricing.plan_selected')::bigint AS selected,
    count(DISTINCT user_id) FILTER (WHERE name = 'pricing.start_tapped')::bigint AS started
FROM events
WHERE source = 'client' AND created_at >= $1;

-- name: FeatureAdoption :one
-- Share of active users who reached each feature in the window. Every numerator
-- is intersected with the active set (the denominator), so a feature count can
-- never exceed active_users — keeping percentages ≤ 100% even while activity
-- history is still short. Read-only surfaces (backup/chat/search/byteai) come
-- from screen.opened events; upload/share are derived from their own tables.
WITH active AS (
    SELECT DISTINCT user_id FROM user_activity_daily WHERE user_activity_daily.day >= sqlc.arg('day')
)
SELECT
    (SELECT count(*) FROM active)::bigint AS active_users,
    (SELECT count(DISTINCT e.user_id) FROM events e JOIN active a ON a.user_id = e.user_id
        WHERE e.name = 'screen.opened' AND e.props->>'screen' = 'backup' AND e.created_at >= sqlc.arg('since'))::bigint AS backup,
    (SELECT count(DISTINCT e.user_id) FROM events e JOIN active a ON a.user_id = e.user_id
        WHERE e.name = 'screen.opened' AND e.props->>'screen' = 'chat'   AND e.created_at >= sqlc.arg('since'))::bigint AS chat,
    (SELECT count(DISTINCT e.user_id) FROM events e JOIN active a ON a.user_id = e.user_id
        WHERE e.name = 'screen.opened' AND e.props->>'screen' = 'search' AND e.created_at >= sqlc.arg('since'))::bigint AS search,
    (SELECT count(DISTINCT e.user_id) FROM events e JOIN active a ON a.user_id = e.user_id
        WHERE e.name = 'screen.opened' AND e.props->>'screen' = 'byteai' AND e.created_at >= sqlc.arg('since'))::bigint AS byteai,
    (SELECT count(DISTINCT f.owner_id) FROM files f JOIN active a ON a.user_id = f.owner_id
        WHERE f.created_at >= sqlc.arg('since'))::bigint AS uploaded,
    (SELECT count(DISTINCT s.owner_id) FROM shares s JOIN active a ON a.user_id = s.owner_id
        WHERE s.created_at >= sqlc.arg('since'))::bigint AS shared;

-- name: ActivationFunnelTotals :one
-- Derivable funnel from existing timestamps: signups, how many ever uploaded,
-- how many uploaded within 24h (activation), how many ever shared / chatted.
SELECT
    (SELECT count(*) FROM users WHERE status = 'active')::bigint AS signups,
    (SELECT count(DISTINCT owner_id) FROM files)::bigint AS ever_uploaded,
    (SELECT count(*) FROM users u WHERE EXISTS (
        SELECT 1 FROM files f WHERE f.owner_id = u.id AND f.created_at <= u.created_at + INTERVAL '24 hours'
    ))::bigint AS activated_24h,
    (SELECT count(DISTINCT owner_id) FROM shares)::bigint AS ever_shared,
    (SELECT count(DISTINCT sender_id) FROM messages)::bigint AS ever_messaged;

-- name: EventCounts :many
-- All client event names + counts over a window (the generic "what are users
-- doing" view). Source=client so server-emitted downloads/activity don't dilute it.
SELECT name, count(*)::bigint AS count
FROM events
WHERE source = 'client' AND created_at >= $1
GROUP BY name ORDER BY count DESC;

-- name: EventPropCounts :many
-- Distribution of one prop value for a given event name (e.g. pricing.viewed by
-- 'source', upload.started by 'source'). Null prop values bucket as '(none)'.
SELECT COALESCE(props->>(sqlc.arg('prop')::text), '(none)')::text AS value, count(*)::bigint AS count
FROM events
WHERE source = 'client' AND name = sqlc.arg('name') AND created_at >= sqlc.arg('since')
GROUP BY 1 ORDER BY count DESC;
