-- name: CreateNotification :one
INSERT INTO notifications (user_id, kind, title, body, link)
VALUES ($1, $2, $3, $4, $5)
RETURNING *;

-- name: CreateNotificationsForUsers :exec
-- Bulk-insert one inbox row per target user (admin campaign fan-out). Reuses the
-- same notifications table the in-app feed reads from.
INSERT INTO notifications (user_id, kind, title, body, link)
SELECT u, $1, $2, $3, $4
FROM unnest(sqlc.arg('user_ids')::uuid[]) AS u;

-- name: ListNotifications :many
SELECT * FROM notifications
WHERE user_id = $1
ORDER BY created_at DESC
LIMIT $2;

-- name: CountUnreadNotifications :one
SELECT count(*) FROM notifications WHERE user_id = $1 AND read_at IS NULL;

-- name: MarkNotificationRead :exec
UPDATE notifications SET read_at = now()
WHERE id = $1 AND user_id = $2 AND read_at IS NULL;

-- name: MarkAllNotificationsRead :exec
UPDATE notifications SET read_at = now()
WHERE user_id = $1 AND read_at IS NULL;

-- name: DeleteNotification :exec
DELETE FROM notifications WHERE id = $1 AND user_id = $2;

-- name: DeleteAllNotifications :exec
DELETE FROM notifications WHERE user_id = $1;
