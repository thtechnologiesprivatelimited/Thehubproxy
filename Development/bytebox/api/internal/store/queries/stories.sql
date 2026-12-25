-- CreateStory posts a story onto one surface: the author alone (both ids NULL),
-- a channel, or a group. The schema's CHECK constraints reject an audience that
-- does not belong to the surface, so an invalid combination cannot be written
-- even if a handler forgets to validate it.
-- name: CreateStory :one
INSERT INTO stories (author_id, file_id, kind, caption, expires_at, audience, channel_id, conversation_id)
VALUES ($1, $2, sqlc.arg('kind'), sqlc.arg('caption'), now() + interval '24 hours',
        sqlc.arg('audience'), sqlc.narg('channel_id'), sqlc.narg('conversation_id'))
RETURNING *;

-- GetStory fetches a single story (for media-serving authorization).
-- name: GetStory :one
SELECT * FROM stories WHERE id = $1 LIMIT 1;

-- ListVisibleStories returns every active story the caller may see, across all
-- three surfaces — their own, users they follow the contacts rule with, channels
-- they subscribe to (plus public channels' public stories), and groups they are
-- in. Visibility is delegated to story_visible_to() so this cannot drift from
-- the media-serving gate. Oldest-first per author.
-- name: ListVisibleStories :many
SELECT s.id, s.author_id, s.file_id, s.kind, s.caption, s.created_at, s.expires_at,
       s.audience, s.channel_id, s.conversation_id,
       u.display_name AS author_name,
       u.username AS author_username,
       (u.avatar_url IS NOT NULL)::bool AS author_has_avatar,
       ch.title AS channel_title,
       (ch.avatar_blob IS NOT NULL)::bool AS channel_has_avatar,
       (sv.viewer_id IS NOT NULL)::bool AS seen
FROM stories s
JOIN users u ON u.id = s.author_id
LEFT JOIN channels ch ON ch.id = s.channel_id
LEFT JOIN story_views sv ON sv.story_id = s.id AND sv.viewer_id = $1
WHERE s.expires_at > now()
  AND story_visible_to(s.author_id, s.channel_id, s.conversation_id, s.audience, $1)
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
SELECT u.id, u.display_name, u.username, (u.avatar_url IS NOT NULL) AS has_avatar, sv.viewed_at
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

-- StoryVisibleTo reports whether [viewer] may see story $1. Shares its rule with
-- ListVisibleStories via story_visible_to(), so the feed and this gate can never
-- disagree. Gates story media serving.
-- name: StoryVisibleTo :one
SELECT EXISTS(
  SELECT 1 FROM stories s
  WHERE s.id = $1 AND s.expires_at > now()
    AND story_visible_to(s.author_id, s.channel_id, s.conversation_id, s.audience, sqlc.arg('viewer'))
) AS ok;
