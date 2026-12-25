-- name: CreatePostComment :one
INSERT INTO post_comments (post_id, channel_id, author_id, body)
VALUES (sqlc.arg('post_id'), sqlc.arg('channel_id'), sqlc.arg('author_id'), sqlc.arg('body'))
RETURNING *;

-- name: IncPostCommentCount :exec
UPDATE channel_posts SET comment_count = comment_count + sqlc.arg('delta') WHERE id = sqlc.arg('id');

-- name: ListPostComments :many
SELECT pc.id, pc.body, pc.created_at, pc.author_id,
       u.display_name, u.username, u.avatar_url
FROM post_comments pc
LEFT JOIN users u ON u.id = pc.author_id
WHERE pc.post_id = $1
ORDER BY pc.created_at ASC
LIMIT 200;

-- name: GetPostComment :one
SELECT * FROM post_comments WHERE id = $1 LIMIT 1;

-- name: DeletePostComment :exec
DELETE FROM post_comments WHERE id = $1;
