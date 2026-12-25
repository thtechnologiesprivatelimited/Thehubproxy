-- name: CreateStory :one
INSERT INTO stories (author_id, file_id, kind, caption, expires_at)
VALUES ($1, $2, sqlc.arg('kind'), sqlc.arg('caption'), now() + interval '24 hours')
RETURNING *;

-- GetStory fetches a single story (for media-serving authorization).
-- name: GetStory :one
SELECT * FROM stories WHERE id = $1 LIMIT 1;

-- ListVisibleStories returns active stories the caller may see — their own, plus
-- anyone they've saved as a contact OR share a direct conversation with (so
-- people you chat with see each other's stories, Telegram-style). Oldest-first
-- per author, with the author's name and whether the caller has seen each one.
-- name: ListVisibleStories :many
SELECT s.id, s.author_id, s.file_id, s.kind, s.caption, s.created_at, s.expires_at,
       u.display_name AS author_name,
       (u.avatar_url IS NOT NULL)::bool AS author_has_avatar,
       (sv.viewer_id IS NOT NULL)::bool AS seen
FROM stories s
JOIN users u ON u.id = s.author_id
LEFT JOIN story_views sv ON sv.story_id = s.id AND sv.viewer_id = $1
WHERE s.expires_at > now()
  AND (s.author_id = $1
       OR s.author_id IN (SELECT peer_id FROM relationships WHERE user_id = $1 AND kind = 'contact')
       OR s.author_id IN (
           SELECT m2.user_id
           FROM conversation_members m1
           JOIN conversation_members m2 ON m2.conversation_id = m1.conversation_id AND m2.user_id <> $1
           JOIN conversations c ON c.id = m1.conversation_id AND c.kind = 'direct'
           WHERE m1.user_id = $1))
ORDER BY s.author_id, s.created_at ASC;

-- AddStoryView records that the caller viewed a story (idempotent).
-- name: AddStoryView :exec
INSERT INTO story_views (story_id, viewer_id) VALUES ($1, $2)
ON CONFLICT (story_id, viewer_id) DO NOTHING;

-- StoryViewCount counts distinct viewers of a story.
-- name: StoryViewCount :one
SELECT COUNT(*)::bigint FROM story_views WHERE story_id = $1;

-- ListStoryViewers returns who viewed a story, newest first (author only).
-- name: ListStoryViewers :many
SELECT u.id, u.display_name, (u.avatar_url IS NOT NULL) AS has_avatar, sv.viewed_at
FROM story_views sv
JOIN users u ON u.id = sv.viewer_id
WHERE sv.story_id = $1
ORDER BY sv.viewed_at DESC
LIMIT 200;

-- DeleteStory removes the caller's own story.
-- name: DeleteStory :exec
DELETE FROM stories WHERE id = $1 AND author_id = $2;

-- DeleteExpiredStories purges stories past their 24h window (janitor).
-- name: DeleteExpiredStories :exec
DELETE FROM stories WHERE expires_at <= now();

-- StoryVisibleTo reports whether [viewer] may see story $1 — author, a saved
-- contact, or someone they share a direct conversation with (matches
-- ListVisibleStories). Gates story media serving.
-- name: StoryVisibleTo :one
SELECT EXISTS(
  SELECT 1 FROM stories s
  WHERE s.id = $1 AND s.expires_at > now()
    AND (s.author_id = sqlc.arg('viewer')
         OR s.author_id IN (SELECT peer_id FROM relationships WHERE user_id = sqlc.arg('viewer') AND kind = 'contact')
         OR s.author_id IN (
             SELECT m2.user_id
             FROM conversation_members m1
             JOIN conversation_members m2 ON m2.conversation_id = m1.conversation_id AND m2.user_id <> sqlc.arg('viewer')
             JOIN conversations c ON c.id = m1.conversation_id AND c.kind = 'direct'
             WHERE m1.user_id = sqlc.arg('viewer')))
) AS ok;
