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

-- ── Retention ────────────────────────────────────────────────────────────────

-- name: CohortRetention :many
-- The number that decides whether any retention work is working: for each signup
-- week, what share of that cohort came back on day 1, days 2-3, 4-7, 8-14, 15-30.
--
-- Day offsets are measured from each user's own signup date, not from the week
-- boundary, so a Monday and a Saturday signup are compared fairly. Buckets are
-- "came back at all within this window", which is what a cohort curve means; the
-- later buckets stay honest for young cohorts because a cohort that has not aged
-- into a window simply reports 0 and the row's `age_days` says why.
WITH c AS (
    SELECT u.id,
           date_trunc('week', u.created_at)::date AS wk,
           u.created_at::date AS d0
    FROM users u
    WHERE u.created_at >= now() - make_interval(days => sqlc.arg('days')::int)
), r AS (
    SELECT c.wk, c.id,
        bool_or((a.day - c.d0) = 1)                AS d1,
        bool_or((a.day - c.d0) BETWEEN 2 AND 3)    AS d3,
        bool_or((a.day - c.d0) BETWEEN 4 AND 7)    AS d7,
        bool_or((a.day - c.d0) BETWEEN 8 AND 14)   AS d14,
        bool_or((a.day - c.d0) BETWEEN 15 AND 30)  AS d30
    FROM c LEFT JOIN user_activity_daily a ON a.user_id = c.id
    GROUP BY 1, 2
)
SELECT wk::date                                                       AS week,
       count(*)::bigint                                               AS cohort,
       (current_date - wk)::int                                       AS age_days,
       count(*) FILTER (WHERE d1)::bigint                             AS d1,
       count(*) FILTER (WHERE d3)::bigint                             AS d2_3,
       count(*) FILTER (WHERE d7)::bigint                             AS d4_7,
       count(*) FILTER (WHERE d14)::bigint                            AS d8_14,
       count(*) FILTER (WHERE d30)::bigint                            AS d15_30
FROM r GROUP BY wk ORDER BY wk;

-- name: DauNewVsReturning :many
-- DAU split by whether that day was the user's FIRST active day. A product that
-- is acquiring fast can show a healthy DAU curve that is almost entirely new
-- installs; only the returning line reflects whether anything is retaining.
WITH first_day AS (
    SELECT user_id, min(day) AS fd FROM user_activity_daily GROUP BY 1
)
SELECT a.day::date                                                    AS day,
       count(*)::bigint                                               AS dau,
       count(*) FILTER (WHERE f.fd = a.day)::bigint                   AS new_users,
       count(*) FILTER (WHERE f.fd < a.day)::bigint                   AS returning_users
FROM user_activity_daily a
JOIN first_day f ON f.user_id = a.user_id
WHERE a.day >= current_date - make_interval(days => sqlc.arg('days')::int)
GROUP BY a.day ORDER BY a.day;

-- name: ActiveDayDistribution :many
-- How many distinct days each user has ever been active. The headline health
-- metric for this product: a one-day-only bucket holding most of the base means
-- acquisition is filling a leaking bucket.
WITH d AS (SELECT user_id, count(*)::int AS days FROM user_activity_daily GROUP BY 1)
SELECT CASE WHEN days = 1 THEN '1'
            WHEN days = 2 THEN '2'
            WHEN days BETWEEN 3 AND 4 THEN '3-4'
            WHEN days BETWEEN 5 AND 9 THEN '5-9'
            WHEN days BETWEEN 10 AND 19 THEN '10-19'
            ELSE '20+' END                                            AS bucket,
       min(days)::int                                                 AS sort_key,
       count(*)::bigint                                               AS users
FROM d GROUP BY 1 ORDER BY sort_key;

-- name: RetentionLevers :one
-- The measured drivers, as a single row. Scoped to users old enough to have had
-- a chance to return (signed up 2-30 days ago) so it is not diluted by people
-- who joined an hour ago and cannot yet be "returned".
WITH c AS (
    SELECT u.id FROM users u
    WHERE u.created_at BETWEEN now() - interval '30 days' AND now() - interval '2 days'
), m AS (
    SELECT c.id,
           (SELECT count(*) FROM channel_members cm WHERE cm.user_id = c.id)::int AS channels,
           EXISTS (SELECT 1 FROM files f WHERE f.owner_id = c.id)                 AS uploaded,
           EXISTS (SELECT 1 FROM device_tokens dt WHERE dt.user_id = c.id)        AS has_token,
           EXISTS (SELECT 1 FROM user_activity_daily a
                   WHERE a.user_id = c.id AND a.day > (SELECT created_at::date FROM users WHERE id = c.id)) AS returned
    FROM c
)
SELECT count(*)::bigint                                               AS cohort,
       count(*) FILTER (WHERE channels <= 1)::bigint                  AS one_channel,
       count(*) FILTER (WHERE channels <= 1 AND returned)::bigint     AS one_channel_returned,
       count(*) FILTER (WHERE channels >= 2)::bigint                  AS multi_channel,
       count(*) FILTER (WHERE channels >= 2 AND returned)::bigint     AS multi_channel_returned,
       count(*) FILTER (WHERE uploaded)::bigint                       AS uploaded,
       count(*) FILTER (WHERE uploaded AND returned)::bigint          AS uploaded_returned,
       count(*) FILTER (WHERE NOT uploaded)::bigint                   AS not_uploaded,
       count(*) FILTER (WHERE NOT uploaded AND returned)::bigint      AS not_uploaded_returned,
       count(*) FILTER (WHERE has_token)::bigint                      AS has_token,
       count(*) FILTER (WHERE has_token AND returned)::bigint         AS has_token_returned,
       count(*) FILTER (WHERE NOT has_token)::bigint                  AS no_token,
       count(*) FILTER (WHERE NOT has_token AND returned)::bigint     AS no_token_returned
FROM m;

-- ── Notifications ────────────────────────────────────────────────────────────

-- name: PushPerformance :one
-- Reach and load for the push rail. `reachable` is the honest audience: everyone
-- else cannot be sent to at all, which caps every notification idea in the
-- product. per_user_day is the load the reachable users actually carry.
SELECT
    (SELECT count(*) FROM users WHERE status = 'active')::bigint                       AS active_users,
    (SELECT count(DISTINCT user_id) FROM device_tokens)::bigint                        AS reachable,
    (SELECT count(*) FROM device_tokens WHERE updated_at >= now() - interval '7 days')::bigint AS tokens_active_7d,
    (SELECT count(*) FROM device_tokens WHERE created_at >= now() - interval '1 day')::bigint  AS tokens_added_24h,
    (SELECT count(*) FROM notifications WHERE created_at >= now() - interval '1 day')::bigint  AS notifications_24h,
    -- Recipients, not "reachable". Notifications go to every member of a
    -- channel, while `reachable` counts only the minority who also have a live
    -- push token — dividing by that overstated the per-user load by ~5x.
    (SELECT count(DISTINCT user_id) FROM notifications
      WHERE created_at >= now() - interval '1 day')::bigint                                    AS notified_users_24h,
    (SELECT count(*) FROM notifications
      WHERE created_at >= now() - interval '1 day' AND read_at IS NOT NULL)::bigint     AS notifications_read_24h,
    (SELECT count(*) FROM retention_push_state WHERE NOT enabled)::bigint               AS opted_out,
    (SELECT count(*) FROM channel_members WHERE muted)::bigint                          AS muted_memberships;

-- name: PushOpenRate :many
-- Direct CTR from client push.opened against server push.sent, per rail per day.
-- Both sides are aggregate rows, so this stays cheap no matter how many devices
-- a fan-out touches.
SELECT created_at::date                                               AS day,
       COALESCE(props->>'rail', 'unknown')                            AS rail,
       count(*) FILTER (WHERE name = 'push.opened')::bigint            AS opened,
       COALESCE(sum((props->>'sent')::bigint) FILTER (WHERE name = 'push.sent'), 0)::bigint AS sent
FROM events
WHERE name IN ('push.sent', 'push.opened')
  AND created_at >= now() - make_interval(days => sqlc.arg('days')::int)
GROUP BY 1, 2 ORDER BY 1, 2;

-- ── Ads ──────────────────────────────────────────────────────────────────────

-- name: AdPerformance :many
-- Per placement and format: requests, impressions, clicks, revenue. AdMob can
-- only report per AD UNIT, and every placement shares the same four units, so
-- this is the only view that can answer "which placement is worth keeping".
-- Revenue arrives as micros from OnPaidEvent.
SELECT COALESCE(props->>'placement', '(none)')::text                  AS placement,
       COALESCE(props->>'format', '(none)')::text                     AS format,
       count(*) FILTER (WHERE name = 'ad.requested')::bigint          AS requested,
       count(*) FILTER (WHERE name = 'ad.loaded')::bigint             AS loaded,
       count(*) FILTER (WHERE name = 'ad.shown')::bigint              AS impressions,
       count(*) FILTER (WHERE name = 'ad.clicked')::bigint            AS clicks,
       count(*) FILTER (WHERE name = 'ad.rewarded')::bigint           AS rewarded,
       count(*) FILTER (WHERE name = 'ad.failed')::bigint             AS failed,
       COALESCE(sum((props->>'micros')::bigint) FILTER (WHERE name = 'ad.revenue'), 0)::bigint AS revenue_micros
FROM events
WHERE name LIKE 'ad.%' AND created_at >= now() - make_interval(days => sqlc.arg('days')::int)
GROUP BY 1, 2 ORDER BY revenue_micros DESC, impressions DESC;

-- name: AdRevenueDaily :many
-- Daily ad revenue and impressions alongside DAU, so ARPDAU is computable
-- without a second round trip.
--
-- DAU comes from a joined CTE rather than a correlated subquery: referencing
-- e.created_at inside a subquery while grouping by e.created_at::date is
-- rejected by Postgres ("subquery uses ungrouped column"), even though sqlc
-- parses it happily.
WITH ad_days AS (
    SELECT e.created_at::date                                         AS day,
           COALESCE(sum((e.props->>'micros')::bigint)
                    FILTER (WHERE e.name = 'ad.revenue'), 0)::bigint   AS revenue_micros,
           count(*) FILTER (WHERE e.name = 'ad.shown')::bigint         AS impressions,
           count(*) FILTER (WHERE e.name = 'ad.clicked')::bigint       AS clicks,
           count(DISTINCT e.user_id)::bigint                           AS users_shown_ads
    FROM events e
    WHERE e.name LIKE 'ad.%'
      AND e.created_at >= now() - make_interval(days => sqlc.arg('days')::int)
    GROUP BY 1
), dau AS (
    SELECT day, count(*)::bigint AS dau
    FROM user_activity_daily
    WHERE day >= (current_date - sqlc.arg('days')::int)
    GROUP BY 1
)
SELECT ad_days.day, ad_days.revenue_micros, ad_days.impressions,
       ad_days.clicks, ad_days.users_shown_ads,
       COALESCE(dau.dau, 0)::bigint AS dau
FROM ad_days LEFT JOIN dau ON dau.day = ad_days.day
ORDER BY ad_days.day;
