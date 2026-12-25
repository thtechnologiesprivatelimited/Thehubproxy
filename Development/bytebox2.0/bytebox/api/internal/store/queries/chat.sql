-- name: CreateConversation :one
INSERT INTO conversations (kind, title, created_by)
VALUES ($1, $2, $3)
RETURNING *;

-- name: AddConversationMember :exec
INSERT INTO conversation_members (conversation_id, user_id, role)
VALUES ($1, $2, $3)
ON CONFLICT DO NOTHING;

-- name: GetConversation :one
SELECT * FROM conversations WHERE id = $1 LIMIT 1;

-- name: GetConversationMember :one
SELECT * FROM conversation_members WHERE conversation_id = $1 AND user_id = $2 LIMIT 1;

-- LockConversationForJoin row-locks the conversation so concurrent group joins
-- serialize against the member-count capacity check (limit never exceeded).
-- name: LockConversationForJoin :one
SELECT id FROM conversations WHERE id = $1 FOR UPDATE;

-- name: CountConversationMembers :one
SELECT count(*)::bigint FROM conversation_members WHERE conversation_id = $1;

-- ── Group management: add/remove/role + invite links ────────────────────────

-- name: RemoveConversationMember :exec
DELETE FROM conversation_members
WHERE conversation_id = sqlc.arg('conversation_id') AND user_id = sqlc.arg('user_id') AND role <> 'owner';

-- name: SetGroupMemberRole :exec
UPDATE conversation_members SET role = sqlc.arg('role')
WHERE conversation_id = sqlc.arg('conversation_id') AND user_id = sqlc.arg('user_id') AND role <> 'owner';

-- name: CreateConversationInvite :one
INSERT INTO conversation_invites (conversation_id, token, created_by, max_uses, expires_at)
VALUES (sqlc.arg('conversation_id'), sqlc.arg('token'), sqlc.arg('created_by'), sqlc.arg('max_uses'), sqlc.narg('expires_at'))
RETURNING *;

-- name: GetConversationInviteByToken :one
SELECT * FROM conversation_invites WHERE token = $1 LIMIT 1;

-- name: IncConversationInviteUses :exec
UPDATE conversation_invites SET uses = uses + 1 WHERE id = $1;

-- name: SetConversationAvatar :exec
UPDATE conversations SET avatar_blob = $2 WHERE id = $1;

-- GetDirectConversation finds an existing 1:1 between two users (dedups direct chats).
-- name: GetDirectConversation :one
SELECT c.* FROM conversations c
WHERE c.kind = 'direct'
  AND EXISTS (SELECT 1 FROM conversation_members m WHERE m.conversation_id = c.id AND m.user_id = $1)
  AND EXISTS (SELECT 1 FROM conversation_members m WHERE m.conversation_id = c.id AND m.user_id = $2)
  AND (SELECT count(*) FROM conversation_members m WHERE m.conversation_id = c.id) = 2
LIMIT 1;

-- name: GetSavedConversation :one
-- The caller's Saved Messages self-conversation (only they are a member).
SELECT c.* FROM conversations c
WHERE c.kind = 'saved'
  AND EXISTS (SELECT 1 FROM conversation_members m WHERE m.conversation_id = c.id AND m.user_id = $1)
LIMIT 1;

-- name: ListUserConversations :many
-- The row's preview needs to describe the last message, not just quote it. A
-- photo with no caption has an empty body, and a list that shows only the body
-- prints "no messages" next to that photo's own timestamp — so the kind, the
-- cover file's kind and the album size come back too, and the client turns them
-- into "Photo" / "7 photos" / "Voice message".
--
-- peer_read_seq is the furthest any OTHER member has read, which is what a
-- delivery tick on our own last message is asking about.
SELECT c.id, c.kind, c.title, c.last_message_at, c.msg_seq, cm.last_read_seq,
  cm.pinned_at, cm.archived_at, cm.muted, (c.avatar_blob IS NOT NULL)::bool AS has_avatar,
  COALESCE(lm.body, '')::text AS last_body,
  lm.sender_id AS last_sender_id,
  COALESCE(lm.kind, '')::text AS last_kind,
  COALESCE(lf.kind, '')::text AS last_file_kind,
  COALESCE(lm.attachment_count, 0)::int AS last_attachments,
  COALESCE(lm.is_deleted, false)::bool AS last_deleted,
  COALESCE(lm.seq, 0)::bigint AS last_seq,
  COALESCE((SELECT MAX(pm.last_read_seq) FROM conversation_members pm
            WHERE pm.conversation_id = c.id AND pm.user_id <> $1), 0)::bigint AS peer_read_seq
FROM conversations c
JOIN conversation_members cm ON cm.conversation_id = c.id AND cm.user_id = $1
LEFT JOIN LATERAL (
  SELECT m.body, m.sender_id, m.kind, m.file_id, m.is_deleted, m.seq,
    (SELECT count(*) FROM message_attachments ma WHERE ma.message_id = m.id)::int AS attachment_count
  FROM messages m WHERE m.conversation_id = c.id ORDER BY m.seq DESC LIMIT 1
) lm ON true
LEFT JOIN files lf ON lf.id = lm.file_id
ORDER BY cm.pinned_at DESC NULLS LAST, c.last_message_at DESC
LIMIT 100;

-- name: SetConversationPinned :exec
UPDATE conversation_members
SET pinned_at = CASE WHEN sqlc.arg('pinned')::bool THEN now() ELSE NULL END
WHERE conversation_id = sqlc.arg('conversation_id') AND user_id = sqlc.arg('user_id');

-- CountPinnedConversations counts the caller's pinned chats, for the plan cap.
-- Excludes the conversation being pinned so re-pinning an already-pinned chat is
-- idempotent rather than a spurious "limit reached" at exactly the cap.
-- name: CountPinnedConversations :one
SELECT COUNT(*)::int FROM conversation_members
WHERE user_id = sqlc.arg('user_id')
  AND pinned_at IS NOT NULL
  AND conversation_id <> sqlc.arg('except_conversation_id');

-- name: SetConversationArchived :exec
UPDATE conversation_members
SET archived_at = CASE WHEN sqlc.arg('archived')::bool THEN now() ELSE NULL END
WHERE conversation_id = sqlc.arg('conversation_id') AND user_id = sqlc.arg('user_id');

-- Search a conversation's messages by body (membership checked in Go).
-- name: SearchConversationMessages :many
SELECT * FROM messages
WHERE conversation_id = sqlc.arg('conversation_id')
  AND is_deleted = false
  AND body ILIKE sqlc.arg('q')
ORDER BY seq DESC
LIMIT 50;

-- name: SearchAllMyMessages :many
-- Messages matching q across every conversation the caller belongs to (global search).
SELECT m.id, m.conversation_id, m.body, m.seq, m.created_at, c.kind, c.title
FROM messages m
JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = sqlc.arg('me')
JOIN conversations c ON c.id = m.conversation_id
WHERE m.is_deleted = false AND m.body ILIKE sqlc.arg('q')
ORDER BY m.created_at DESC
LIMIT 20;

-- name: SearchMyMedia :many
-- Search bar media/files/audio/links tabs: the caller's messages carrying an
-- attachment of the given type (media=image/video, files=doc/archive/other,
-- audio=audio, links=body has a URL), optionally narrowed by q.
SELECT m.id, m.conversation_id, m.body, m.created_at, m.file_id,
       f.name AS file_name, f.kind AS file_kind, c.kind AS conv_kind, c.title AS conv_title
FROM messages m
JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = sqlc.arg('me')
JOIN conversations c ON c.id = m.conversation_id
LEFT JOIN files f ON f.id = m.file_id
WHERE m.is_deleted = false
  AND (
    (sqlc.arg('type')::text = 'media' AND f.kind IN ('image', 'video')) OR
    (sqlc.arg('type')::text = 'files' AND f.kind IN ('doc', 'archive', 'other')) OR
    (sqlc.arg('type')::text = 'audio' AND f.kind = 'audio') OR
    (sqlc.arg('type')::text = 'links' AND m.body ~* 'https?://')
  )
  AND (m.body ILIKE sqlc.arg('qpat') OR f.name ILIKE sqlc.arg('qpat'))
ORDER BY m.created_at DESC
LIMIT 40;

-- name: ListConversationMemberUsers :many
SELECT u.id, u.display_name, u.username, u.avatar_url, cm.role, cm.last_read_seq, cm.last_delivered_seq
FROM conversation_members cm
JOIN users u ON u.id = cm.user_id
WHERE cm.conversation_id = $1;

-- name: ListConversationMemberIDs :many
SELECT user_id FROM conversation_members WHERE conversation_id = $1;

-- NextConversationSeq row-locks the conversation and hands out the next message seq.
-- name: NextConversationSeq :one
UPDATE conversations SET msg_seq = msg_seq + 1, last_message_at = now()
WHERE id = $1
RETURNING msg_seq;

-- name: CreateMessage :one
INSERT INTO messages (conversation_id, sender_id, seq, body, file_id, reply_to_id, forward_from_message_id, forward_from_user_id, kind, meta)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, sqlc.arg('kind'), sqlc.arg('meta'))
RETURNING *;

-- name: GetMessageByID :one
SELECT * FROM messages WHERE id = $1 LIMIT 1;

-- UpdateMessageBody edits a message — scoped to the sender, only if not deleted.
-- Returns no row (→ 403/404) when the caller isn't the author or it's deleted.
-- name: UpdateMessageBody :one
UPDATE messages SET body = sqlc.arg('body'), edited_at = now()
WHERE id = sqlc.arg('id') AND conversation_id = sqlc.arg('conversation_id')
  AND sender_id = sqlc.arg('sender_id') AND is_deleted = false
RETURNING *;

-- UpdateMessageLiveLocation merges a live-location patch ({lat,lng} moves the
-- pin, {live_until} ends the share) into a live_location message's meta —
-- scoped to the sender, only while not deleted.
-- name: UpdateMessageLiveLocation :one
UPDATE messages SET meta = COALESCE(meta, '{}'::jsonb) || sqlc.arg('patch')::jsonb
WHERE id = sqlc.arg('id') AND conversation_id = sqlc.arg('conversation_id')
  AND sender_id = sqlc.arg('sender_id') AND kind = 'live_location' AND is_deleted = false
RETURNING *;

-- SoftDeleteMessage clears a message's content but keeps the row (seq integrity).
-- name: SoftDeleteMessage :one
UPDATE messages SET is_deleted = true, body = '', file_id = NULL
WHERE id = sqlc.arg('id') AND conversation_id = sqlc.arg('conversation_id')
  AND sender_id = sqlc.arg('sender_id')
RETURNING *;

-- name: PinMessage :exec
INSERT INTO conversation_pins (conversation_id, message_id, pinned_by)
VALUES ($1, $2, $3)
ON CONFLICT DO NOTHING;

-- name: UnpinMessage :exec
DELETE FROM conversation_pins WHERE conversation_id = $1 AND message_id = $2;

-- name: ListPinnedMessages :many
SELECT m.* FROM conversation_pins p
JOIN messages m ON m.id = p.message_id
WHERE p.conversation_id = $1
ORDER BY p.pinned_at DESC;

-- name: ListMessages :many
SELECT * FROM messages
WHERE conversation_id = sqlc.arg('conversation_id')
  AND (sqlc.arg('before')::bigint = 0 OR seq < sqlc.arg('before')::bigint)
ORDER BY seq DESC
LIMIT sqlc.arg('lim');

-- name: SetLastRead :exec
UPDATE conversation_members SET last_read_seq = GREATEST(last_read_seq, $3)
WHERE conversation_id = $1 AND user_id = $2;

-- SetLastDelivered bumps the delivered watermark (monotonic) for the ✓✓-grey tick.
-- name: SetLastDelivered :exec
UPDATE conversation_members SET last_delivered_seq = GREATEST(last_delivered_seq, $3)
WHERE conversation_id = $1 AND user_id = $2;

-- MessageFileAuthorized reports whether a user may access a file attachment:
-- they must be a member of a conversation that contains a message referencing
-- the file either as the cover (messages.file_id) OR as an album attachment.
-- name: MessageFileAuthorized :one
SELECT EXISTS (
    SELECT 1 FROM messages m
    JOIN conversation_members cm ON cm.conversation_id = m.conversation_id
    WHERE m.conversation_id = $1 AND cm.user_id = $3
      AND (
        m.file_id = $2
        OR EXISTS (
            SELECT 1 FROM message_attachments ma
            WHERE ma.message_id = m.id AND ma.file_id = $2
        )
      )
) AS ok;

-- ── Album attachments (Telegram-style multi-file messages) ──────────────────────

-- name: AddMessageAttachment :exec
INSERT INTO message_attachments (message_id, file_id, position)
VALUES ($1, $2, $3);

-- name: DeleteMessageAttachments :exec
DELETE FROM message_attachments WHERE message_id = $1;

-- ListMessageAttachments hydrates one message's attachments in order.
-- name: ListMessageAttachments :many
SELECT a.position, f.id, f.name, f.size_bytes, f.kind, f.status, f.duration_s
FROM message_attachments a
JOIN files f ON f.id = a.file_id
WHERE a.message_id = $1
ORDER BY a.position;

-- ListMessageAttachmentsBatch hydrates many messages' attachments in one query
-- (no N+1 across a page). Ordered by message then album position.
-- name: ListMessageAttachmentsBatch :many
SELECT a.message_id, a.position, f.id, f.name, f.size_bytes, f.kind, f.status, f.duration_s
FROM message_attachments a
JOIN files f ON f.id = a.file_id
WHERE a.message_id = ANY(sqlc.arg('message_ids')::uuid[])
ORDER BY a.message_id, a.position;

-- ── Poll messages (Telegram-style polls in DMs/groups) ──────────────────────────

-- name: VoteMessagePoll :exec
INSERT INTO message_poll_votes (message_id, user_id, option_index)
VALUES (sqlc.arg('message_id'), sqlc.arg('user_id'), sqlc.arg('option_index'))
ON CONFLICT (message_id, user_id) DO UPDATE SET option_index = EXCLUDED.option_index;

-- name: ListMessagePollTally :many
SELECT option_index, COUNT(*)::bigint AS votes FROM message_poll_votes
WHERE message_id = $1 GROUP BY option_index;

-- name: GetMessagePollMyVote :one
SELECT option_index FROM message_poll_votes WHERE message_id = $1 AND user_id = $2;

-- name: DeleteConversation :exec
-- Owner-initiated group delete. Members/messages/pins/invites cascade (all FKs
-- are ON DELETE CASCADE). Authorize role='owner' in the handler.
DELETE FROM conversations WHERE id = $1;

-- name: ClearConversationMessages :exec
-- Telegram "Clear history": wipe all messages, keep the conversation.
DELETE FROM messages WHERE conversation_id = $1;

-- ── DM mute + user-profile data (Telegram-style profile screen) ─────────────

-- name: SetConversationMuted :exec
UPDATE conversation_members SET muted = sqlc.arg('muted')
WHERE conversation_id = sqlc.arg('conversation_id') AND user_id = sqlc.arg('user_id');

-- name: ListMutedMemberIDs :many
SELECT user_id FROM conversation_members WHERE conversation_id = $1 AND muted = true;

-- ListConversationMedia lists every live file shared in a conversation (message
-- covers + album attachments), newest first. Membership is checked in the handler.
-- name: ListConversationMedia :many
SELECT f.* FROM files f
WHERE f.deleted_at IS NULL AND f.id IN (
  SELECT ma.file_id FROM message_attachments ma JOIN messages m ON m.id = ma.message_id WHERE m.conversation_id = $1
  UNION
  SELECT m.file_id FROM messages m WHERE m.conversation_id = $1 AND m.file_id IS NOT NULL
)
ORDER BY f.created_at DESC
LIMIT 90;

-- ListMutualGroups returns the group conversations shared by two users (the
-- "groups in common" on a user profile).
-- name: ListMutualGroups :many
SELECT c.id, c.title, (c.avatar_blob IS NOT NULL)::bool AS has_avatar,
  (SELECT count(*) FROM conversation_members m WHERE m.conversation_id = c.id)::int AS member_count
FROM conversations c
JOIN conversation_members a ON a.conversation_id = c.id AND a.user_id = sqlc.arg('me')
JOIN conversation_members b ON b.conversation_id = c.id AND b.user_id = sqlc.arg('other')
WHERE c.kind = 'group'
ORDER BY c.last_message_at DESC;

-- ListConversationSharedFiles: every attachment on this conversation's live
-- messages (album rows ∪ the legacy single file_id) whose file kind is in the
-- requested set — newest first. Feeds the group-profile Media/Files/Music tabs.
-- name: ListConversationSharedFiles :many
WITH att AS (
    SELECT m.id AS message_id, m.created_at, ma.file_id
    FROM messages m
    JOIN message_attachments ma ON ma.message_id = m.id
    WHERE m.conversation_id = sqlc.arg('conversation_id') AND m.is_deleted = false
    UNION
    SELECT m.id, m.created_at, m.file_id
    FROM messages m
    WHERE m.conversation_id = sqlc.arg('conversation_id') AND m.is_deleted = false AND m.file_id IS NOT NULL
)
SELECT att.message_id, att.created_at, f.id AS file_id, f.name, f.kind, f.size_bytes, f.duration_s
FROM att
JOIN files f ON f.id = att.file_id
WHERE f.kind = ANY(sqlc.arg('kinds')::text[])
ORDER BY att.created_at DESC
LIMIT 100;

-- ListConversationLinkMessages: live messages whose body carries a URL.
-- name: ListConversationLinkMessages :many
SELECT id, body, created_at FROM messages
WHERE conversation_id = $1 AND is_deleted = false AND body ~* 'https?://'
ORDER BY created_at DESC
LIMIT 100;

-- ListConversationPollMessages: poll messages for the profile Polls tab.
-- name: ListConversationPollMessages :many
SELECT * FROM messages
WHERE conversation_id = $1 AND is_deleted = false AND kind = 'poll'
ORDER BY created_at DESC
LIMIT 50;
