-- name: GetPrivacy :one
SELECT * FROM user_privacy WHERE user_id = $1 LIMIT 1;

-- name: UpsertPrivacy :one
INSERT INTO user_privacy (user_id, last_seen, online_status, profile_photo, read_receipts, phone_discoverable, discoverable, phone_visibility, phone_findable, updated_at)
VALUES (sqlc.arg('user_id'), sqlc.arg('last_seen'), sqlc.arg('online_status'), sqlc.arg('profile_photo'),
        sqlc.arg('read_receipts'), sqlc.arg('phone_discoverable'), sqlc.arg('discoverable'),
        sqlc.arg('phone_visibility'), sqlc.arg('phone_findable'), now())
ON CONFLICT (user_id) DO UPDATE SET
    last_seen          = EXCLUDED.last_seen,
    online_status      = EXCLUDED.online_status,
    profile_photo      = EXCLUDED.profile_photo,
    read_receipts      = EXCLUDED.read_receipts,
    phone_discoverable = EXCLUDED.phone_discoverable,
    discoverable       = EXCLUDED.discoverable,
    phone_visibility   = EXCLUDED.phone_visibility,
    phone_findable     = EXCLUDED.phone_findable,
    updated_at         = now()
RETURNING *;

-- ── Last Seen & Online: "my contacts except…" exception list ────────────────

-- name: AddLastSeenException :exec
INSERT INTO last_seen_exceptions (user_id, excluded_id)
VALUES ($1, $2)
ON CONFLICT DO NOTHING;

-- name: ClearLastSeenExceptions :exec
DELETE FROM last_seen_exceptions WHERE user_id = $1;

-- name: ListLastSeenExceptions :many
SELECT excluded_id FROM last_seen_exceptions WHERE user_id = $1 ORDER BY created_at;

-- name: IsLastSeenExcluded :one
SELECT EXISTS(
    SELECT 1 FROM last_seen_exceptions WHERE user_id = $1 AND excluded_id = $2
) AS excluded;

-- ── Batched presence visibility (conversation list; no N+1) ─────────────────

-- ListOnlineStatusFor returns each listed user's online-status privacy. Users
-- with no privacy row are simply absent → the caller defaults them to 'everyone'.
-- name: ListOnlineStatusFor :many
SELECT user_id, online_status FROM user_privacy
WHERE user_id = ANY(sqlc.arg('ids')::uuid[]);

-- ContactsWhoAdded returns, among the given peers, those who have the viewer
-- saved as a contact (peer → viewer direction) — i.e. peers to whom the viewer
-- counts as "my contact".
-- name: ContactsWhoAdded :many
SELECT user_id FROM relationships
WHERE peer_id = sqlc.arg('viewer') AND kind = 'contact'
  AND user_id = ANY(sqlc.arg('ids')::uuid[]);

-- ExcludedByAmong returns, among the given peers, those who put the viewer on
-- their last-seen exception list.
-- name: ExcludedByAmong :many
SELECT user_id FROM last_seen_exceptions
WHERE excluded_id = sqlc.arg('viewer') AND user_id = ANY(sqlc.arg('ids')::uuid[]);
