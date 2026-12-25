-- Platform moderation: abuse-report triage and the content-takedown ledger.
--
-- Everything here is admin-only. Report rows are written by POST /v1/reports and
-- POST /v1/channels/{id}/report (see social.sql CreateUserReport); until this
-- file existed nothing could read them back.

-- ── Reports ─────────────────────────────────────────────────────────────────

-- name: ListReportsAdmin :many
-- Triage queue. Filters are optional (NULL = no filter). Reporter and target are
-- hydrated here rather than in N+1 follow-up queries — the queue shows names, and
-- a report whose target user was since deleted must still render, hence LEFT JOIN.
SELECT
    r.id,
    r.reason,
    r.details,
    r.status,
    r.created_at,
    r.resolved_at,
    r.resolved_by,
    r.resolution_note,
    r.reporter_id,
    rep.display_name  AS reporter_name,
    rep.email         AS reporter_email,
    r.target_user_id,
    tu.display_name   AS target_user_name,
    tu.email          AS target_user_email,
    tu.status         AS target_user_status,
    r.target_channel_id,
    tc.title          AS target_channel_title,
    tc.handle         AS target_channel_handle,
    tc.visibility     AS target_channel_visibility,
    tc.subscriber_count AS target_channel_subscribers,
    r.target_message_id
FROM user_reports r
LEFT JOIN users    rep ON rep.id = r.reporter_id
LEFT JOIN users    tu  ON tu.id  = r.target_user_id
LEFT JOIN channels tc  ON tc.id  = r.target_channel_id
WHERE (sqlc.narg('status')::text IS NULL OR r.status = sqlc.narg('status'))
  AND (sqlc.narg('reason')::text IS NULL OR r.reason ILIKE '%' || sqlc.narg('reason') || '%')
  AND (
        sqlc.narg('kind')::text IS NULL
        OR (sqlc.narg('kind') = 'user'    AND r.target_user_id    IS NOT NULL)
        OR (sqlc.narg('kind') = 'channel' AND r.target_channel_id IS NOT NULL)
        OR (sqlc.narg('kind') = 'message' AND r.target_message_id IS NOT NULL)
      )
ORDER BY r.created_at DESC
LIMIT sqlc.arg('lim') OFFSET sqlc.arg('off');

-- name: CountReportsAdmin :one
SELECT count(*)::bigint FROM user_reports r
WHERE (sqlc.narg('status')::text IS NULL OR r.status = sqlc.narg('status'))
  AND (sqlc.narg('reason')::text IS NULL OR r.reason ILIKE '%' || sqlc.narg('reason') || '%')
  AND (
        sqlc.narg('kind')::text IS NULL
        OR (sqlc.narg('kind') = 'user'    AND r.target_user_id    IS NOT NULL)
        OR (sqlc.narg('kind') = 'channel' AND r.target_channel_id IS NOT NULL)
        OR (sqlc.narg('kind') = 'message' AND r.target_message_id IS NOT NULL)
      );

-- name: CountReportsByStatus :many
-- Drives the queue's status tabs and the sidebar badge in one round-trip.
SELECT status, count(*)::bigint AS count FROM user_reports GROUP BY status;

-- name: GetReportAdmin :one
SELECT
    r.id,
    r.reason,
    r.details,
    r.status,
    r.created_at,
    r.resolved_at,
    r.resolved_by,
    r.resolution_note,
    r.reporter_id,
    rep.display_name  AS reporter_name,
    rep.email         AS reporter_email,
    r.target_user_id,
    tu.display_name   AS target_user_name,
    tu.email          AS target_user_email,
    tu.status         AS target_user_status,
    tu.plan           AS target_user_plan,
    tu.created_at     AS target_user_joined,
    r.target_channel_id,
    tc.title          AS target_channel_title,
    tc.handle         AS target_channel_handle,
    tc.visibility     AS target_channel_visibility,
    tc.subscriber_count AS target_channel_subscribers,
    tc.owner_id       AS target_channel_owner_id,
    r.target_message_id,
    m.body            AS target_message_body,
    m.sender_id       AS target_message_sender_id,
    m.conversation_id AS target_message_conversation_id
FROM user_reports r
LEFT JOIN users    rep ON rep.id = r.reporter_id
LEFT JOIN users    tu  ON tu.id  = r.target_user_id
LEFT JOIN channels tc  ON tc.id  = r.target_channel_id
LEFT JOIN messages m   ON m.id   = r.target_message_id
WHERE r.id = $1
LIMIT 1;

-- name: SetReportStatus :exec
-- resolved_at is set only for terminal states, so re-opening a report clears it.
UPDATE user_reports
SET status          = sqlc.arg('status'),
    resolution_note = sqlc.arg('resolution_note'),
    resolved_by     = sqlc.arg('resolved_by'),
    resolved_at     = CASE
                        WHEN sqlc.arg('status')::text IN ('actioned', 'dismissed') THEN now()
                        ELSE NULL
                      END
WHERE id = sqlc.arg('id');

-- name: CountReportsAgainstUser :one
-- "Has this account been reported before?" — the single most useful number when
-- triaging, so it is its own cheap query rather than a join on the detail read.
SELECT count(*)::bigint FROM user_reports WHERE target_user_id = $1;

-- name: CountReportsAgainstChannel :one
SELECT count(*)::bigint FROM user_reports WHERE target_channel_id = $1;

-- ── Takedown ledger ─────────────────────────────────────────────────────────

-- name: CreateTakedown :one
-- Plain INSERT, deliberately not an upsert: idx_content_takedowns_active is a
-- PARTIAL unique index, and ON CONFLICT cannot infer it without repeating
-- `WHERE reverted_at IS NULL` (SQLSTATE 42P10 otherwise, which sqlc's
-- static-only codegen would not catch). Callers check GetActiveTakedown first
-- inside the same transaction; the index is the backstop against a race.
INSERT INTO content_takedowns (target_kind, target_id, owner_id, report_id, reason, actor)
VALUES (sqlc.arg('target_kind'), sqlc.arg('target_id'), sqlc.narg('owner_id'),
        sqlc.narg('report_id'), sqlc.arg('reason'), sqlc.arg('actor'))
RETURNING *;

-- name: GetActiveTakedown :one
SELECT * FROM content_takedowns
WHERE target_kind = $1 AND target_id = $2 AND reverted_at IS NULL
LIMIT 1;

-- name: GetTakedown :one
SELECT * FROM content_takedowns WHERE id = $1 LIMIT 1;

-- name: RevertTakedown :exec
UPDATE content_takedowns
SET reverted_at = now(), reverted_by = sqlc.arg('reverted_by')
WHERE id = sqlc.arg('id') AND reverted_at IS NULL;

-- name: ListTakedowns :many
SELECT
    t.*,
    u.display_name AS owner_name,
    u.email        AS owner_email
FROM content_takedowns t
LEFT JOIN users u ON u.id = t.owner_id
WHERE (sqlc.narg('target_kind')::text IS NULL OR t.target_kind = sqlc.narg('target_kind'))
  AND (sqlc.narg('active')::bool IS NULL
       OR (sqlc.narg('active') = true  AND t.reverted_at IS NULL)
       OR (sqlc.narg('active') = false AND t.reverted_at IS NOT NULL))
ORDER BY t.created_at DESC
LIMIT sqlc.arg('lim') OFFSET sqlc.arg('off');

-- name: CountTakedowns :one
SELECT count(*)::bigint FROM content_takedowns t
WHERE (sqlc.narg('target_kind')::text IS NULL OR t.target_kind = sqlc.narg('target_kind'))
  AND (sqlc.narg('active')::bool IS NULL
       OR (sqlc.narg('active') = true  AND t.reverted_at IS NULL)
       OR (sqlc.narg('active') = false AND t.reverted_at IS NOT NULL));

-- ── Takedown effects (admin-scoped, no owner_id predicate) ──────────────────

-- name: AdminSoftDeleteFile :exec
-- The owner-scoped SoftDeleteFile cannot be reused: a takedown acts on content
-- the admin does not own.
UPDATE files SET deleted_at = now(), updated_at = now() WHERE id = $1;

-- name: AdminRestoreFile :exec
UPDATE files SET deleted_at = NULL, updated_at = now() WHERE id = $1;

-- name: AdminGetFile :one
SELECT * FROM files WHERE id = $1 LIMIT 1;

-- name: AdminRevokeSharesForFile :exec
-- A file takedown must kill its public links too, or the content stays reachable
-- through /v1/shares/{token}/stream even though the file row is soft-deleted.
UPDATE shares SET revoked_at = now() WHERE file_id = $1 AND revoked_at IS NULL;

-- name: AdminRestoreSharesForFile :exec
-- Reverting a takedown un-revokes only the links that the takedown itself
-- revoked, identified by having been revoked at or after the takedown time. A
-- link the owner had already revoked before the takedown stays revoked.
--
-- `since` is cast so sqlc types it as a plain time.Time rather than a nullable
-- pointer: a nil there would make the predicate `revoked_at >= NULL`, which is
-- NULL for every row, so the restore would silently un-revoke nothing.
UPDATE shares SET revoked_at = NULL
WHERE file_id = sqlc.arg('file_id') AND revoked_at >= sqlc.arg('since')::timestamptz;

-- name: AdminRevokeShareByToken :exec
-- Admin counterpart to RevokeShare, which is owner-scoped
-- (`WHERE token = $1 AND owner_id = $2`) and so cannot kill someone else's link.
UPDATE shares SET revoked_at = now() WHERE token = $1;

-- name: AdminGetShareByToken :one
SELECT
    s.*,
    u.display_name AS owner_name,
    u.email        AS owner_email,
    f.name         AS file_name,
    f.kind         AS file_kind
FROM shares s
LEFT JOIN users u ON u.id = s.owner_id
LEFT JOIN files f ON f.id = s.file_id
WHERE s.token = $1
LIMIT 1;

-- name: AdminSoftDeleteMessage :exec
UPDATE messages SET is_deleted = true WHERE id = $1;

-- name: AdminRestoreMessage :exec
UPDATE messages SET is_deleted = false WHERE id = $1;

-- name: AdminDeleteStory :exec
-- Stories carry no soft-delete column; expiry is the only lifecycle. Expiring it
-- immediately is the takedown, and it is why story takedowns are irreversible.
UPDATE stories SET expires_at = now() WHERE id = $1;

-- ── Platform channel oversight ──────────────────────────────────────────────

-- name: AdminListChannels :many
SELECT
    c.id,
    c.handle,
    c.title,
    c.visibility,
    c.subscriber_count,
    c.post_seq,
    c.created_at,
    c.owner_id,
    u.display_name AS owner_name,
    u.email        AS owner_email,
    u.status       AS owner_status,
    (SELECT count(*)::bigint FROM user_reports r WHERE r.target_channel_id = c.id) AS report_count
FROM channels c
LEFT JOIN users u ON u.id = c.owner_id
WHERE (sqlc.narg('visibility')::text IS NULL OR c.visibility = sqlc.narg('visibility'))
  AND (
        sqlc.narg('q')::text IS NULL
        OR c.title  ILIKE '%' || sqlc.narg('q') || '%'
        OR c.handle ILIKE '%' || sqlc.narg('q') || '%'
      )
  AND (sqlc.narg('reported')::bool IS NULL
       OR sqlc.narg('reported') = false
       OR EXISTS (SELECT 1 FROM user_reports r WHERE r.target_channel_id = c.id))
ORDER BY c.subscriber_count DESC, c.created_at DESC
LIMIT sqlc.arg('lim') OFFSET sqlc.arg('off');

-- name: CountAdminChannels :one
SELECT count(*)::bigint FROM channels c
WHERE (sqlc.narg('visibility')::text IS NULL OR c.visibility = sqlc.narg('visibility'))
  AND (
        sqlc.narg('q')::text IS NULL
        OR c.title  ILIKE '%' || sqlc.narg('q') || '%'
        OR c.handle ILIKE '%' || sqlc.narg('q') || '%'
      )
  AND (sqlc.narg('reported')::bool IS NULL
       OR sqlc.narg('reported') = false
       OR EXISTS (SELECT 1 FROM user_reports r WHERE r.target_channel_id = c.id));

-- name: AdminGetChannel :one
SELECT
    c.*,
    u.display_name AS owner_name,
    u.email        AS owner_email,
    u.status       AS owner_status,
    (SELECT count(*)::bigint FROM user_reports r WHERE r.target_channel_id = c.id) AS report_count,
    (SELECT count(*)::bigint FROM channel_posts p WHERE p.channel_id = c.id)       AS post_count
FROM channels c
LEFT JOIN users u ON u.id = c.owner_id
WHERE c.id = $1
LIMIT 1;

-- name: AdminSetChannelVisibility :exec
UPDATE channels SET visibility = $2 WHERE id = $1;

-- name: AdminListChannelPosts :many
SELECT p.id, p.seq, p.body, p.kind, p.file_id, p.created_at, p.author_id,
       f.name AS file_name, f.kind AS file_kind
FROM channel_posts p
LEFT JOIN files f ON f.id = p.file_id
WHERE p.channel_id = $1
ORDER BY p.seq DESC
LIMIT sqlc.arg('lim') OFFSET sqlc.arg('off');
