-- name: CreateChannel :one
INSERT INTO channels (owner_id, handle, title, about, visibility, subscriber_count)
VALUES ($1, $2, $3, $4, $5, 1)
RETURNING *;

-- name: AddChannelMember :exec
INSERT INTO channel_members (channel_id, user_id, role)
VALUES ($1, $2, $3)
ON CONFLICT DO NOTHING;

-- name: RemoveChannelMember :exec
DELETE FROM channel_members WHERE channel_id = $1 AND user_id = $2;

-- name: IncChannelSubscribers :exec
UPDATE channels SET subscriber_count = subscriber_count + $2 WHERE id = $1;

-- LockChannelForCount row-locks the channel and returns its current subscriber
-- count. Every capacity-gated join takes this lock first, so concurrent joins
-- serialize and the configured limit is never exceeded.
-- name: LockChannelForCount :one
SELECT subscriber_count FROM channels WHERE id = $1 FOR UPDATE;

-- name: GetChannel :one
SELECT * FROM channels WHERE id = $1 LIMIT 1;

-- name: GetChannelByHandle :one
SELECT * FROM channels WHERE handle = $1::text LIMIT 1;

-- name: UpdateChannelType :one
-- Set a channel's visibility and public handle (create-early flow: the channel
-- is minted at the name step, then its type/link is set on the settings screen).
UPDATE channels
SET visibility = sqlc.arg('visibility'), handle = sqlc.narg('handle')
WHERE id = sqlc.arg('id')
RETURNING *;

-- name: SetChannelAutoDelete :one
UPDATE channels SET auto_delete_seconds = sqlc.arg('auto_delete_seconds')
WHERE id = sqlc.arg('id')
RETURNING *;

-- PurgeExpiredChannelPosts deletes posts older than each channel's auto-delete
-- window (comments / reactions / votes / attachments cascade). Returns the count.
-- name: PurgeExpiredChannelPosts :execrows
DELETE FROM channel_posts p
USING channels c
WHERE p.channel_id = c.id
  AND c.auto_delete_seconds > 0
  AND p.created_at < now() - make_interval(secs => c.auto_delete_seconds);

-- name: UpdateChannelInfo :one
-- Rename / re-describe a channel (owner/admin edit screen). Each field is
-- optional — a NULL arg leaves the existing value untouched.
UPDATE channels
SET title = COALESCE(sqlc.narg('title'), title),
    about = COALESCE(sqlc.narg('about'), about)
WHERE id = sqlc.arg('id')
RETURNING *;

-- name: GetChannelMember :one
SELECT * FROM channel_members WHERE channel_id = $1 AND user_id = $2 LIMIT 1;

-- name: ListMyChannels :many
-- Pinned first, newest next — the same ordering the chat list uses, so the two
-- tabs behave alike rather than each having its own idea of order.
SELECT c.* FROM channels c
JOIN channel_members cm ON cm.channel_id = c.id AND cm.user_id = $1
ORDER BY cm.pinned_at DESC NULLS LAST, c.created_at DESC;

-- name: ListMyPinnedChannelIDs :many
-- Which of the caller's channels are pinned. A separate lookup, like the
-- archived and role maps beside it: widening the list row would mean rebuilding
-- the channel struct field by field in the handler, and the next column added
-- to channels would be dropped there in silence.
SELECT channel_id FROM channel_members
WHERE user_id = $1 AND pinned_at IS NOT NULL;

-- name: SetChannelPinned :exec
UPDATE channel_members
SET pinned_at = CASE WHEN sqlc.arg('pinned')::bool THEN now() ELSE NULL END
WHERE channel_id = sqlc.arg('channel_id') AND user_id = sqlc.arg('user_id');

-- CountPinnedChannels counts the caller's pinned channels for the plan cap.
-- Excludes the one being pinned so re-pinning an already-pinned channel is
-- idempotent rather than a spurious "limit reached" at exactly the cap — the
-- same shape as CountPinnedConversations.
-- name: CountPinnedChannels :one
SELECT COUNT(*)::int FROM channel_members
WHERE user_id = sqlc.arg('user_id')
  AND pinned_at IS NOT NULL
  AND channel_id <> sqlc.arg('except_channel_id');

-- name: ListPublicChannels :many
SELECT * FROM channels
WHERE visibility = 'public'
ORDER BY subscriber_count DESC, created_at DESC
LIMIT 50;

-- name: NextChannelSeq :one
UPDATE channels SET post_seq = post_seq + 1 WHERE id = $1 RETURNING post_seq;

-- name: CreateChannelPost :one
INSERT INTO channel_posts (channel_id, author_id, seq, body, file_id, kind, meta)
VALUES ($1, $2, $3, $4, $5, sqlc.arg('kind'), sqlc.arg('meta'))
RETURNING *;

-- name: VoteChannelPoll :exec
INSERT INTO channel_poll_votes (post_id, user_id, option_index)
VALUES (sqlc.arg('post_id'), sqlc.arg('user_id'), sqlc.arg('option_index'))
ON CONFLICT (post_id, user_id) DO UPDATE SET option_index = EXCLUDED.option_index;

-- name: ListChannelPollTally :many
SELECT option_index, COUNT(*)::bigint AS votes FROM channel_poll_votes
WHERE post_id = $1 GROUP BY option_index;

-- name: GetChannelPollMyVote :one
SELECT option_index FROM channel_poll_votes WHERE post_id = $1 AND user_id = $2;

-- name: GetChannelPostByID :one
SELECT * FROM channel_posts WHERE id = $1 LIMIT 1;

-- name: DeleteChannelPost :exec
DELETE FROM channel_posts WHERE id = $1 AND channel_id = $2;

-- name: EditChannelPost :execrows
-- Edit a post's text, but only within 15 minutes of posting. Zero rows affected
-- means the post is gone or the edit window has closed.
UPDATE channel_posts SET body = $3
WHERE id = $1 AND channel_id = $2 AND created_at > now() - interval '15 minutes';

-- name: ListChannelPosts :many
SELECT * FROM channel_posts
WHERE channel_id = sqlc.arg('channel_id')
  AND (sqlc.arg('before')::bigint = 0 OR seq < sqlc.arg('before')::bigint)
ORDER BY seq DESC
LIMIT sqlc.arg('lim');

-- name: ListChannelSubscriberIDs :many
SELECT user_id FROM channel_members WHERE channel_id = $1;

-- ListChannelMembers returns every member with their user info and role, sorted
-- owner → admins → subscribers, then by name (for the Administrators screen).
-- name: ListChannelMembers :many
SELECT u.id, u.display_name, u.username, u.avatar_url, cm.role, cm.perms
FROM channel_members cm
JOIN users u ON u.id = cm.user_id
WHERE cm.channel_id = sqlc.arg('channel_id')
ORDER BY
  CASE cm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,
  u.display_name
LIMIT sqlc.arg('lim') OFFSET sqlc.arg('off');

-- ListChannelAdmins is what NON-admin viewers get instead of the full roster.
-- The full member list of a public channel is effectively the whole user table
-- (everyone is auto-subscribed to the official channel), so handing it to any
-- logged-in caller published the entire user base. Admins are the only part
-- the Administrators screen ever needed.
-- name: ListChannelAdmins :many
SELECT u.id, u.display_name, u.username, u.avatar_url, cm.role, cm.perms
FROM channel_members cm
JOIN users u ON u.id = cm.user_id
WHERE cm.channel_id = $1 AND cm.role IN ('owner', 'admin')
ORDER BY CASE cm.role WHEN 'owner' THEN 0 ELSE 1 END, u.display_name;

-- name: ListChannelMutedIDs :many
-- Subscribers who have muted the channel — skipped in the post push-notify loop.
SELECT user_id FROM channel_members WHERE channel_id = $1 AND muted = true;

-- name: SetChannelMemberMuted :exec
UPDATE channel_members SET muted = sqlc.arg('muted')
WHERE channel_id = sqlc.arg('channel_id') AND user_id = sqlc.arg('user_id');

-- ── Channel management: pin / share / search / roles / invites ───────────────

-- name: SetChannelPostPinned :exec
UPDATE channel_posts SET pinned = sqlc.arg('pinned')
WHERE id = sqlc.arg('id') AND channel_id = sqlc.arg('channel_id');

-- name: ListPinnedChannelPosts :many
SELECT * FROM channel_posts WHERE channel_id = $1 AND pinned = true ORDER BY seq DESC;

-- name: IncChannelPostShares :one
UPDATE channel_posts SET share_count = share_count + 1 WHERE id = $1 RETURNING share_count;

-- name: SearchChannelPosts :many
SELECT * FROM channel_posts
WHERE channel_id = sqlc.arg('channel_id') AND body ILIKE sqlc.arg('q')
ORDER BY seq DESC LIMIT 50;

-- name: SearchAllMyChannelPosts :many
-- Posts matching q across every channel the caller is a member of (global search).
SELECT p.id, p.channel_id, p.seq, p.body, p.created_at, ch.title AS channel_title
FROM channel_posts p
JOIN channel_members cm ON cm.channel_id = p.channel_id AND cm.user_id = sqlc.arg('me')
JOIN channels ch ON ch.id = p.channel_id
WHERE p.body ILIKE sqlc.arg('q')
ORDER BY p.created_at DESC
LIMIT 12;

-- name: SearchPublicChannelsQ :many
-- Public channel discovery by title / handle / about (Find Channels).
SELECT * FROM channels
WHERE visibility = 'public'
  AND (title ILIKE sqlc.arg('q') OR about ILIKE sqlc.arg('q') OR handle ILIKE sqlc.arg('q'))
ORDER BY subscriber_count DESC, created_at DESC
LIMIT 20;

-- name: SetChannelMemberRole :exec
UPDATE channel_members SET role = sqlc.arg('role')
WHERE channel_id = sqlc.arg('channel_id') AND user_id = sqlc.arg('user_id') AND role <> 'owner';

-- ── F3 Channel Settings: moderation + permissions ───────────────────────────

-- name: SetChannelFlags :one
-- Set the join-approval / comments / restrict-sharing switches (owner/admin). NULL leaves as-is.
UPDATE channels
SET join_approval    = COALESCE(sqlc.narg('join_approval'), join_approval),
    comments_enabled = COALESCE(sqlc.narg('comments_enabled'), comments_enabled),
    restrict_sharing = COALESCE(sqlc.narg('restrict_sharing'), restrict_sharing)
WHERE id = sqlc.arg('id')
RETURNING *;

-- name: SetChannelAdminPerms :exec
-- Set an admin's granular permission flags. Only touches role='admin' rows.
UPDATE channel_members SET perms = sqlc.narg('perms')
WHERE channel_id = sqlc.arg('channel_id') AND user_id = sqlc.arg('user_id') AND role = 'admin';

-- name: TransferChannelOwnership :exec
-- Reassign channels.owner_id (used inside a tx that also swaps the two roles).
UPDATE channels SET owner_id = sqlc.arg('owner_id') WHERE id = sqlc.arg('id');

-- name: SetChannelMemberRoleAny :exec
-- Role setter without the owner guard (ownership-transfer only): lets us demote
-- the outgoing owner to admin.
UPDATE channel_members SET role = sqlc.arg('role')
WHERE channel_id = sqlc.arg('channel_id') AND user_id = sqlc.arg('user_id');

-- name: BanChannelMember :exec
INSERT INTO channel_bans (channel_id, user_id, banned_by)
VALUES (sqlc.arg('channel_id'), sqlc.arg('user_id'), sqlc.narg('banned_by'))
ON CONFLICT DO NOTHING;

-- name: UnbanChannelMember :exec
DELETE FROM channel_bans WHERE channel_id = $1 AND user_id = $2;

-- name: IsChannelBanned :one
SELECT EXISTS(SELECT 1 FROM channel_bans WHERE channel_id = $1 AND user_id = $2) AS banned;

-- name: ListChannelBans :many
SELECT u.id, u.display_name, u.username, u.avatar_url, b.created_at
FROM channel_bans b JOIN users u ON u.id = b.user_id
WHERE b.channel_id = $1 ORDER BY b.created_at DESC;

-- name: DecChannelSubscribers :exec
UPDATE channels SET subscriber_count = GREATEST(subscriber_count - $2, 0) WHERE id = $1;

-- name: AddJoinRequest :exec
INSERT INTO channel_join_requests (channel_id, user_id)
VALUES (sqlc.arg('channel_id'), sqlc.arg('user_id'))
ON CONFLICT DO NOTHING;

-- name: DeleteJoinRequest :exec
DELETE FROM channel_join_requests WHERE channel_id = $1 AND user_id = $2;

-- name: HasJoinRequest :one
SELECT EXISTS(SELECT 1 FROM channel_join_requests WHERE channel_id = $1 AND user_id = $2) AS pending;

-- name: ListJoinRequests :many
SELECT u.id, u.display_name, u.username, u.avatar_url, jr.created_at
FROM channel_join_requests jr JOIN users u ON u.id = jr.user_id
WHERE jr.channel_id = $1 ORDER BY jr.created_at ASC;

-- name: CountJoinRequests :one
SELECT count(*) FROM channel_join_requests WHERE channel_id = $1;

-- name: CreateChannelInvite :one
INSERT INTO channel_invites (channel_id, token, created_by, max_uses, expires_at, name, approve_new_members)
VALUES (sqlc.arg('channel_id'), sqlc.arg('token'), sqlc.arg('created_by'), sqlc.arg('max_uses'), sqlc.narg('expires_at'),
        sqlc.arg('name'), sqlc.arg('approve_new_members'))
RETURNING *;

-- name: GetChannelInviteByToken :one
SELECT * FROM channel_invites WHERE token = $1 LIMIT 1;

-- ListChannelInvites returns a channel's invite links, newest first, with the
-- creator's name. Feeds the manage screen: a channel may hold several links at
-- once (a permanent one, a one-day one, a 10-use one), and without a list the
-- only link anybody can act on is the one they happen to still have on screen.
-- name: ListChannelInvites :many
SELECT i.id, i.token, i.max_uses, i.uses, i.expires_at, i.created_at,
       i.name, i.approve_new_members,
       i.created_by, u.display_name AS creator_name
FROM channel_invites i
LEFT JOIN users u ON u.id = i.created_by
WHERE i.channel_id = $1
ORDER BY i.created_at DESC
LIMIT 100;

-- name: IncChannelInviteUses :exec
UPDATE channel_invites SET uses = uses + 1 WHERE id = $1;

-- name: DeleteChannelInvite :exec
-- Revoke an invite link (the old token stops resolving; a fresh one is minted).
DELETE FROM channel_invites WHERE channel_id = sqlc.arg('channel_id') AND token = sqlc.arg('token');

-- name: SetChannelAvatar :exec
UPDATE channels SET avatar_blob = $2 WHERE id = $1;

-- name: SetChannelBanner :exec
UPDATE channels SET banner_blob = $2 WHERE id = $1;

-- ChannelPostFileAuthorized reports whether a user may access a channel-post file
-- attachment: a post must reference it as the cover (channel_posts.file_id) OR as
-- an album attachment, AND the channel is public or the user is a member.
-- name: ChannelPostFileAuthorized :one
SELECT EXISTS (
    SELECT 1 FROM channel_posts p
    JOIN channels c ON c.id = p.channel_id
    WHERE p.channel_id = $1
      AND (
        p.file_id = $2
        OR EXISTS (
            SELECT 1 FROM channel_post_attachments pa
            WHERE pa.post_id = p.id AND pa.file_id = $2
        )
      )
      AND (c.visibility = 'public' OR EXISTS (
        SELECT 1 FROM channel_members cm WHERE cm.channel_id = c.id AND cm.user_id = $3))
) AS ok;

-- ── Album attachments (Telegram-style multi-file posts) ─────────────────────────

-- name: AddChannelPostAttachment :exec
INSERT INTO channel_post_attachments (post_id, file_id, position)
VALUES ($1, $2, $3);

-- ListChannelPostAttachments hydrates one post's attachments in order.
-- name: ListChannelPostAttachments :many
SELECT a.position, f.id, f.name, f.size_bytes, f.kind, f.status, f.duration_s
FROM channel_post_attachments a
JOIN files f ON f.id = a.file_id
WHERE a.post_id = $1
ORDER BY a.position;

-- ListChannelPostAttachmentsBatch hydrates many posts' attachments in one query.
-- name: ListChannelPostAttachmentsBatch :many
SELECT a.post_id, a.position, f.id, f.name, f.size_bytes, f.kind, f.status, f.duration_s
FROM channel_post_attachments a
JOIN files f ON f.id = a.file_id
WHERE a.post_id = ANY(sqlc.arg('post_ids')::uuid[])
ORDER BY a.post_id, a.position;

-- name: DeleteChannel :exec
-- Owner-initiated channel delete. Members/posts/comments/invites/scheduled posts
-- cascade. Authorize role='owner' in the handler.
DELETE FROM channels WHERE id = $1;

-- ListChannelSharedFiles: every attachment on this channel's posts (album rows
-- ∪ the legacy single file_id) whose file kind is in the requested set —
-- newest first. Feeds the profile Media/Files/Music tabs.
-- name: ListChannelSharedFiles :many
WITH att AS (
    SELECT cp.id AS post_id, cp.created_at, cpa.file_id
    FROM channel_posts cp
    JOIN channel_post_attachments cpa ON cpa.post_id = cp.id
    WHERE cp.channel_id = sqlc.arg('channel_id')
    UNION
    SELECT cp.id, cp.created_at, cp.file_id
    FROM channel_posts cp
    WHERE cp.channel_id = sqlc.arg('channel_id') AND cp.file_id IS NOT NULL
)
SELECT att.post_id, att.created_at, f.id AS file_id, f.name, f.kind, f.size_bytes, f.duration_s
FROM att
JOIN files f ON f.id = att.file_id
WHERE f.kind = ANY(sqlc.arg('kinds')::text[])
ORDER BY att.created_at DESC
LIMIT 100;

-- ListChannelLinkPosts: posts whose body carries a URL — the profile Links tab.
-- name: ListChannelLinkPosts :many
SELECT id, body, created_at FROM channel_posts
WHERE channel_id = $1 AND body ~* 'https?://'
ORDER BY created_at DESC
LIMIT 100;

-- ListChannelPollPosts: poll posts for the profile Polls tab.
-- name: ListChannelPollPosts :many
SELECT * FROM channel_posts
WHERE channel_id = $1 AND kind = 'poll'
ORDER BY created_at DESC
LIMIT 50;

-- SetChannelArchived archives/unarchives a channel for one subscriber (mirrors
-- SetConversationArchived). NULL archived_at = active.
-- name: SetChannelArchived :exec
UPDATE channel_members
SET archived_at = CASE WHEN sqlc.arg('archived')::bool THEN now() ELSE NULL END
WHERE channel_id = sqlc.arg('channel_id') AND user_id = sqlc.arg('user_id');

-- ListMyArchivedChannelIDs returns the channels the caller has archived, so the
-- list handler can flag them without changing ListMyChannels' row shape.
-- name: ListMyArchivedChannelIDs :many
SELECT channel_id FROM channel_members WHERE user_id = $1 AND archived_at IS NOT NULL;

-- ChannelStats aggregates a channel's headline numbers for the Statistics screen.
-- name: ChannelStats :one
SELECT
  (SELECT subscriber_count FROM channels WHERE channels.id = sqlc.arg('channel_id')) AS subscribers,
  COUNT(*)::bigint AS posts,
  COALESCE(SUM(view_count), 0)::bigint AS views,
  COALESCE(SUM(share_count), 0)::bigint AS shares,
  COALESCE(SUM(comment_count), 0)::bigint AS comments
FROM channel_posts WHERE channel_id = sqlc.arg('channel_id');

-- ChannelTopPosts returns the most-viewed posts for the Statistics screen.
-- name: ChannelTopPosts :many
SELECT id, body, kind, view_count, share_count, comment_count, created_at
FROM channel_posts WHERE channel_id = $1
ORDER BY view_count DESC, created_at DESC LIMIT 5;

-- InsertChannelAdminLog records one admin action for the Recent Actions log.
-- name: InsertChannelAdminLog :exec
INSERT INTO channel_admin_log (channel_id, actor_id, action, target)
VALUES (sqlc.arg('channel_id'), sqlc.arg('actor_id'), sqlc.arg('action'), sqlc.arg('target'));

-- ListChannelAdminLog returns recent admin actions (newest first) with the
-- actor's display name for the Recent Actions screen.
-- name: ListChannelAdminLog :many
SELECT l.id, l.action, l.target, l.created_at, l.actor_id,
       COALESCE(u.display_name, 'Someone') AS actor_name,
       u.username AS actor_username
FROM channel_admin_log l
LEFT JOIN users u ON u.id = l.actor_id
WHERE l.channel_id = $1
ORDER BY l.created_at DESC
LIMIT 100;

-- ListMyChannelRoles returns the caller's role in each channel they belong to,
-- so the channel list can expose it (drives "can I post/share here?") without
-- changing ListMyChannels' row shape.
-- name: ListMyChannelRoles :many
SELECT channel_id, role FROM channel_members WHERE user_id = $1;


-- ListDiscoverChannels powers the Discover tab: public channels the caller is
-- NOT already in, freshest first.
--
-- The membership filter is the point. Ordering plain subscriber_count DESC with
-- no filter made the one auto-join channel — which holds essentially the entire
-- user base — row 1 of Discover for every user, listed directly beneath the same
-- channel in "My channels". The single screen whose job is to get someone into a
-- second channel was recommending the one they already had. Users sitting in one
-- channel return at 15.5%; in two, 64.6%.
--
-- Ranking is recency-led rather than popularity-led for the same reason: with
-- one channel dwarfing the rest, size ranking is a fixed list. A channel posted
-- in within the last two weeks sorts first, then by how recently, and only then
-- by size as a tiebreak. Recency is an ORDER BY term and not a WHERE clause on
-- purpose, so a user who has joined everything active still sees something
-- rather than an empty screen.
-- name: ListDiscoverChannels :many
SELECT c.* FROM channels c
LEFT JOIN LATERAL (
    SELECT cp.created_at
    FROM channel_posts cp
    WHERE cp.channel_id = c.id
    ORDER BY cp.seq DESC
    LIMIT 1
) lp ON true
WHERE c.visibility = 'public'
  AND NOT EXISTS (
      SELECT 1 FROM channel_members cm
      WHERE cm.channel_id = c.id AND cm.user_id = sqlc.arg('user_id')
  )
ORDER BY (lp.created_at IS NOT NULL AND lp.created_at > now() - interval '14 days') DESC,
         lp.created_at DESC NULLS LAST,
         c.subscriber_count DESC,
         c.created_at DESC
LIMIT 24;


-- PublicChannelPostPosterFile resolves the file whose thumbnail represents a
-- post: the cover (channel_posts.file_id) if set, else the first album
-- attachment by position.
--
-- Deliberately scoped to PUBLIC channels only. It backs an unauthenticated
-- endpoint because FCM fetches notification images server-side and cannot carry
-- a bearer token, so this must never resolve for a private channel. A thumbnail
-- of a public channel's post is the same class of data the share poster already
-- serves publicly; the file bytes themselves stay behind the authed route.
-- name: PublicChannelPostPosterFile :one
SELECT COALESCE(
           p.file_id,
           (SELECT pa.file_id FROM channel_post_attachments pa
            WHERE pa.post_id = p.id ORDER BY pa.position LIMIT 1)
       ) AS file_id
FROM channel_posts p
JOIN channels c ON c.id = p.channel_id
WHERE p.id = sqlc.arg('post_id')
  AND p.channel_id = sqlc.arg('channel_id')
  AND c.visibility = 'public';

-- ListChannelPostAttachments hydrates one post's attachments in order.
