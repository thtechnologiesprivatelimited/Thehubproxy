-- name: EnsureRetentionState :exec
-- Enrols a user in the retention schedule on first device registration. The
-- initial slot is jittered so a signup spike doesn't create a synchronised
-- cohort that then pushes in lockstep forever.
INSERT INTO retention_push_state (user_id, next_push_at)
VALUES ($1, now() + (random() * interval '2 hours'))
ON CONFLICT (user_id) DO NOTHING;

-- name: GetRetentionState :one
SELECT * FROM retention_push_state WHERE user_id = $1;

-- name: SetRetentionEnabled :one
-- Per-user opt-out from the Settings toggle. Re-enabling schedules the next
-- push 1-3h out rather than immediately, so toggling can't be used to spam.
INSERT INTO retention_push_state (user_id, enabled, next_push_at)
VALUES (sqlc.arg('user_id'), sqlc.arg('enabled'), now() + (random() * interval '2 hours') + interval '1 hour')
ON CONFLICT (user_id) DO UPDATE SET
    enabled      = EXCLUDED.enabled,
    next_push_at = CASE
                     WHEN EXCLUDED.enabled AND NOT retention_push_state.enabled
                       THEN EXCLUDED.next_push_at
                     ELSE retention_push_state.next_push_at
                   END,
    updated_at   = now()
RETURNING *;

-- name: ClaimDueRetentionPushes :many
-- Atomically claims the users whose retention push is due and rolls each one's
-- schedule forward in the same statement.
--
-- Claim-then-send (rather than send-then-record) is deliberate: the row is
-- already rescheduled before any FCM call happens, so a worker that dies
-- mid-sweep drops at most one notification instead of replaying the batch. The
-- row lock plus SKIP LOCKED means two workers sweeping concurrently split the
-- batch rather than both sending to the same users.
--
-- Per-row random() gives every user an independent gap in [min_minutes,
-- max_minutes], so the population stays spread out instead of collapsing into
-- one synchronised wave. last_variant advances by a random 1..variants-1 step,
-- which picks a different copy line every time without ever repeating the
-- previous one.
--
-- The LATERAL resolves what the nudge should actually TALK ABOUT: the unmuted
-- channel with the most recent post, that post, and whether the post landed
-- after the user was last seen. Evergreen "check your channels" copy pointing at
-- a bare tab measured a 2.17% open rate; naming the real channel and the real
-- post is the whole point of the rewrite. A user with no fresh post still gets
-- their channel back so the fallback copy can at least deep-link somewhere real
-- instead of the generic Channels tab.
WITH due AS (
    SELECT s.user_id
    FROM retention_push_state s
    JOIN users u ON u.id = s.user_id AND u.status = 'active'
    WHERE s.enabled
      AND s.next_push_at <= now()
      AND EXISTS (SELECT 1 FROM device_tokens dt WHERE dt.user_id = s.user_id)
      AND (s.sent_on IS DISTINCT FROM (now() AT TIME ZONE sqlc.arg('tz')::text)::date
           OR s.sent_today < sqlc.arg('daily_cap')::int)
    ORDER BY s.next_push_at
    LIMIT sqlc.arg('lim')::int
    FOR UPDATE OF s SKIP LOCKED
)
UPDATE retention_push_state s
SET next_push_at = retention_next_slot(
        now() + make_interval(mins => (
            sqlc.arg('min_minutes')::int
            + floor(random() * (sqlc.arg('max_minutes')::int - sqlc.arg('min_minutes')::int + 1))::int
        )),
        sqlc.arg('tz')::text,
        sqlc.arg('quiet_start')::int,
        sqlc.arg('quiet_end')::int
    ),
    last_variant = (s.last_variant + 1
                    + floor(random() * GREATEST(sqlc.arg('variants')::int - 1, 1))::int)
                   % sqlc.arg('variants')::int,
    sent_today   = CASE WHEN s.sent_on IS DISTINCT FROM (now() AT TIME ZONE sqlc.arg('tz')::text)::date
                        THEN 1 ELSE s.sent_today + 1 END,
    sent_on      = (now() AT TIME ZONE sqlc.arg('tz')::text)::date,
    last_push_at = now(),
    updated_at   = now()
FROM due d
JOIN users du ON du.id = d.user_id
LEFT JOIN LATERAL (
    SELECT c.id                                                        AS channel_id,
           c.title                                                     AS channel_title,
           (c.visibility = 'public')                                   AS channel_public,
           p.id                                                        AS post_id,
           p.body                                                      AS post_body,
           (p.created_at > COALESCE(du.last_active_at, to_timestamp(0))) AS post_is_fresh
    FROM channel_members cm
    JOIN channels c ON c.id = cm.channel_id
    -- Newest post per candidate channel, walked off idx_channel_posts_seq
    -- (channel_id, seq DESC) rather than a created_at sort.
    LEFT JOIN LATERAL (
        SELECT cp.id, cp.body, cp.created_at
        FROM channel_posts cp
        WHERE cp.channel_id = c.id
        ORDER BY cp.seq DESC
        LIMIT 1
    ) p ON true
    WHERE cm.user_id = d.user_id
      AND NOT cm.muted
    ORDER BY p.created_at DESC NULLS LAST
    LIMIT 1
) fresh ON true
WHERE s.user_id = d.user_id
-- COALESCE is load-bearing, not cosmetic: sqlc cannot infer nullability through
-- a LEFT JOIN LATERAL and types these columns NOT NULL, so a user with no
-- unmuted channel (or a channel with no posts) would return SQL NULLs and blow
-- up the Scan for the ENTIRE claimed batch. Sentinels keep the generated types
-- honest; Go treats uuid.Nil / "" / false as "nothing to talk about".
RETURNING s.user_id, s.last_variant,
          COALESCE(fresh.channel_id, '00000000-0000-0000-0000-000000000000'::uuid) AS channel_id,
          COALESCE(fresh.channel_title, '')                                        AS channel_title,
          COALESCE(fresh.channel_public, false)                                    AS channel_public,
          COALESCE(fresh.post_id, '00000000-0000-0000-0000-000000000000'::uuid)    AS post_id,
          COALESCE(fresh.post_body, '')                                            AS post_body,
          COALESCE(fresh.post_is_fresh, false)                                     AS post_is_fresh;

-- name: UpdateRetentionConfig :one
UPDATE app_config
SET retention_push_enabled = sqlc.arg('enabled'),
    retention_min_minutes  = sqlc.arg('min_minutes'),
    retention_max_minutes  = sqlc.arg('max_minutes'),
    retention_daily_cap    = sqlc.arg('daily_cap'),
    retention_quiet_start  = sqlc.arg('quiet_start'),
    retention_quiet_end    = sqlc.arg('quiet_end'),
    retention_timezone     = sqlc.arg('timezone'),
    updated_at             = now()
WHERE id = 1
RETURNING *;

-- name: RetentionStats :one
-- Admin read-out.
--
-- due_now MUST mirror ClaimDueRetentionPushes' filters (active user, at least
-- one device token). Counting bare past-due rows instead looks right on day one
-- and then rots: once dead tokens are pruned, those users keep satisfying
-- "enabled AND next_push_at <= now()" forever while being permanently
-- unclaimable, so the number climbs and stops meaning anything. `reachable` is
-- the honest audience size — enrolled minus opted-out minus anyone with no live
-- device — and is usually far below `enrolled`.
SELECT
    count(*)                                                              AS enrolled,
    count(*) FILTER (WHERE NOT s.enabled)                                 AS opted_out,
    count(*) FILTER (WHERE s.enabled AND u.id IS NOT NULL
                       AND d.present IS NOT NULL)                         AS reachable,
    count(*) FILTER (WHERE s.enabled AND u.id IS NOT NULL
                       AND d.present IS NOT NULL
                       AND s.next_push_at <= now())                       AS due_now,
    count(*) FILTER (WHERE s.last_push_at > now() - interval '24 hours')  AS pushed_24h
FROM retention_push_state s
LEFT JOIN users u ON u.id = s.user_id AND u.status = 'active'
LEFT JOIN LATERAL (
    SELECT 1 AS present FROM device_tokens dt WHERE dt.user_id = s.user_id LIMIT 1
) d ON true;

-- name: DeleteDeviceTokens :exec
-- Prunes tokens FCM reported as permanently undeliverable (uninstalled app,
-- wrong sender). FCM never expires these itself, so without this the table only
-- grows and every fan-out wastes quota re-sending to dead devices.
DELETE FROM device_tokens WHERE token = ANY(sqlc.arg('tokens')::text[]);
