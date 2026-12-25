-- Public user search by username / display name (exact email/phone handled in
-- Go via GetUserByEmail / GetUserByPhone). Excludes the caller and anyone who
-- has blocked them.
-- name: SearchUsersByName :many
SELECT id, display_name, username, avatar_url
FROM users
WHERE status = 'active'
  AND id <> sqlc.arg('me')
  AND id NOT IN (
        SELECT user_id FROM relationships WHERE peer_id = sqlc.arg('me') AND kind = 'blocked'
      )
  -- Username matches are PREFIX-anchored (qpre = 'abc%'), which kills
  -- substring enumeration. Display-name matches stay substring but are
  -- restricted to people the caller already has as a contact, so a stranger's
  -- name can never be walked.
  AND ( username ILIKE sqlc.arg('qpre')
        OR ( display_name ILIKE sqlc.arg('q')
             AND EXISTS (SELECT 1 FROM relationships rc
                          WHERE rc.user_id = sqlc.arg('me')
                            AND rc.peer_id = users.id
                            AND rc.kind = 'contact') ) )
ORDER BY display_name ASC
LIMIT 20;

-- ── Suggested users (Instagram-style discovery) ─────────────────────────────
-- Discoverable, active users the caller has no relationship (contact/blocked,
-- either direction) or direct chat with, most-recently-active first. A missing
-- user_privacy row means discoverable, matching the loadPrivacy default.
-- name: ListSuggestedUsers :many
SELECT u.id, u.display_name, u.username, u.avatar_url, u.bio
FROM users u
LEFT JOIN user_privacy p ON p.user_id = u.id
WHERE u.status = 'active'
  AND u.id <> sqlc.arg('me')
  AND COALESCE(p.discoverable, true)
  AND NOT EXISTS (
        SELECT 1 FROM relationships r
        WHERE (r.user_id = sqlc.arg('me') AND r.peer_id = u.id)
           OR (r.user_id = u.id AND r.peer_id = sqlc.arg('me'))
      )
  AND NOT EXISTS (
        SELECT 1 FROM conversations c
        JOIN conversation_members m1 ON m1.conversation_id = c.id AND m1.user_id = sqlc.arg('me')
        JOIN conversation_members m2 ON m2.conversation_id = c.id AND m2.user_id = u.id
        WHERE c.kind = 'direct'
      )
ORDER BY u.last_active_at DESC NULLS LAST, u.created_at DESC
LIMIT sqlc.arg('lim') OFFSET sqlc.arg('off');

-- ── Connection requests ─────────────────────────────────────────────────────

-- name: UpsertContactRequest :one
INSERT INTO contact_requests (requester_id, recipient_id, message, status)
VALUES (sqlc.arg('requester'), sqlc.arg('recipient'), sqlc.arg('message'), 'pending')
ON CONFLICT (requester_id, recipient_id)
DO UPDATE SET status = 'pending', message = EXCLUDED.message, created_at = now(), responded_at = NULL
RETURNING *;

-- name: IsContact :one
SELECT EXISTS(
    SELECT 1 FROM relationships WHERE user_id = $1 AND peer_id = $2 AND kind = 'contact'
) AS is_contact;

-- name: GetContactRequest :one
SELECT * FROM contact_requests WHERE id = $1 LIMIT 1;

-- name: GetContactRequestBetween :one
SELECT * FROM contact_requests
WHERE requester_id = sqlc.arg('requester') AND recipient_id = sqlc.arg('recipient') LIMIT 1;

-- name: ListIncomingRequests :many
SELECT cr.id, cr.message, cr.status, cr.created_at,
       u.id AS user_id, u.display_name, u.username, u.avatar_url
FROM contact_requests cr
JOIN users u ON u.id = cr.requester_id
WHERE cr.recipient_id = sqlc.arg('me') AND cr.status = 'pending'
ORDER BY cr.created_at DESC;

-- name: ListOutgoingRequests :many
SELECT cr.id, cr.message, cr.status, cr.created_at,
       u.id AS user_id, u.display_name, u.username, u.avatar_url
FROM contact_requests cr
JOIN users u ON u.id = cr.recipient_id
WHERE cr.requester_id = sqlc.arg('me') AND cr.status = 'pending'
ORDER BY cr.created_at DESC;

-- name: SetContactRequestStatus :one
UPDATE contact_requests SET status = sqlc.arg('status'), responded_at = now()
WHERE id = sqlc.arg('id')
RETURNING *;

-- name: CountIncomingRequests :one
SELECT count(*) FROM contact_requests WHERE recipient_id = $1 AND status = 'pending';

-- Mutual contacts shared by two users (optional "mutual connections").
-- name: ListMutualContacts :many
SELECT u.id, u.display_name, u.username, u.avatar_url
FROM relationships r1
JOIN relationships r2 ON r1.peer_id = r2.peer_id
JOIN users u ON u.id = r1.peer_id
WHERE r1.user_id = sqlc.arg('a') AND r1.kind = 'contact'
  AND r2.user_id = sqlc.arg('b') AND r2.kind = 'contact'
ORDER BY u.display_name ASC;

-- ── Reports ─────────────────────────────────────────────────────────────────

-- name: CreateUserReport :one
INSERT INTO user_reports (reporter_id, target_user_id, target_message_id, target_channel_id, reason, details)
VALUES (sqlc.arg('reporter'), sqlc.narg('target_user'), sqlc.narg('target_message'),
        sqlc.narg('target_channel'), sqlc.arg('reason'), sqlc.arg('details'))
RETURNING id;
