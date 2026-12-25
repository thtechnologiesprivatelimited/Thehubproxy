-- name: CreateScheduledPost :one
INSERT INTO scheduled_posts (channel_id, author_id, body, file_id, scheduled_at)
VALUES (sqlc.arg('channel_id'), sqlc.arg('author_id'), sqlc.arg('body'), sqlc.narg('file_id'), sqlc.arg('scheduled_at'))
RETURNING *;

-- name: GetScheduledPost :one
SELECT * FROM scheduled_posts WHERE id = $1 LIMIT 1;

-- name: ListScheduledPosts :many
SELECT * FROM scheduled_posts
WHERE channel_id = $1 AND status = 'pending'
ORDER BY scheduled_at ASC;

-- name: SetScheduledPostStatus :exec
UPDATE scheduled_posts SET status = sqlc.arg('status') WHERE id = sqlc.arg('id');
