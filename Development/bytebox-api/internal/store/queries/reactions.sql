-- ── Message reactions ──────────────────────────────────────────────────────────

-- name: AddMessageReaction :exec
INSERT INTO message_reactions (message_id, user_id, emoji)
VALUES ($1, $2, $3)
ON CONFLICT DO NOTHING;

-- DeleteMessageReaction returns the number of rows removed so the handler can tell
-- whether the toggle turned the reaction off (1) or it wasn't there (0 → add it).
-- name: DeleteMessageReaction :execrows
DELETE FROM message_reactions WHERE message_id = $1 AND user_id = $2 AND emoji = $3;

-- ListMessageReactions aggregates one message's reactions into emoji/count/reacted.
-- name: ListMessageReactions :many
SELECT emoji, count(*) AS count, bool_or(user_id = sqlc.arg('me')) AS reacted
FROM message_reactions
WHERE message_id = sqlc.arg('message_id')
GROUP BY emoji
ORDER BY count DESC, emoji;

-- ListMessageReactionsBatch hydrates many messages in one query (no N+1).
-- name: ListMessageReactionsBatch :many
SELECT message_id, emoji, count(*) AS count, bool_or(user_id = sqlc.arg('me')) AS reacted
FROM message_reactions
WHERE message_id = ANY(sqlc.arg('message_ids')::uuid[])
GROUP BY message_id, emoji
ORDER BY message_id, count DESC, emoji;

-- ── Channel post reactions ──────────────────────────────────────────────────────

-- name: AddPostReaction :exec
INSERT INTO post_reactions (post_id, user_id, emoji)
VALUES ($1, $2, $3)
ON CONFLICT DO NOTHING;

-- name: DeletePostReaction :execrows
DELETE FROM post_reactions WHERE post_id = $1 AND user_id = $2 AND emoji = $3;

-- name: ListUserPostReactionEmojis :many
-- The emojis a user currently has on a post (to enforce one reaction each).
SELECT emoji FROM post_reactions WHERE post_id = $1 AND user_id = $2;

-- name: DeleteUserPostReactions :exec
DELETE FROM post_reactions WHERE post_id = $1 AND user_id = $2;

-- name: ListPostReactions :many
SELECT emoji, count(*) AS count, bool_or(user_id = sqlc.arg('me')) AS reacted
FROM post_reactions
WHERE post_id = sqlc.arg('post_id')
GROUP BY emoji
ORDER BY count DESC, emoji;

-- name: ListPostReactionsBatch :many
SELECT post_id, emoji, count(*) AS count, bool_or(user_id = sqlc.arg('me')) AS reacted
FROM post_reactions
WHERE post_id = ANY(sqlc.arg('post_ids')::uuid[])
GROUP BY post_id, emoji
ORDER BY post_id, count DESC, emoji;
