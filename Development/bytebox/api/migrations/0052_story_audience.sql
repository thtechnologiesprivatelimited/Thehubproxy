-- +goose Up
-- +goose StatementBegin

-- Stories gain an explicit audience, and can now belong to a channel or a group
-- instead of only to a user.
--
--   'contacts' — user story: saved contacts + people you share a DM with. The
--                rule stories shipped with, so it is the backfill default and
--                every existing row keeps exactly the audience it had.
--   'public'   — any signed-in user. Media stays behind auth; "public" means
--                every account, NOT the open web.
--   'members'  — channel subscribers / group members only.
--
-- Follows Telegram: users choose their own reach, channels may publish outward,
-- and a group's content never leaves the group (neither Telegram nor Instagram
-- has group stories at all — a group story here is always members-only).
ALTER TABLE stories
    ADD COLUMN audience        TEXT NOT NULL DEFAULT 'contacts'
        CHECK (audience IN ('contacts', 'public', 'members')),
    ADD COLUMN channel_id      UUID REFERENCES channels(id) ON DELETE CASCADE,
    ADD COLUMN conversation_id UUID REFERENCES conversations(id) ON DELETE CASCADE;

-- A story belongs to exactly one surface: the author alone, a channel, or a
-- group. Both set would make the visibility predicate ambiguous.
ALTER TABLE stories
    ADD CONSTRAINT stories_single_surface
        CHECK (num_nonnulls(channel_id, conversation_id) <= 1);

-- Each surface may only use the audiences that make sense for it. This is what
-- stops a group story from ever being written as 'public' — the privacy rule is
-- enforced by the schema, not only by the handler that happens to write it.
ALTER TABLE stories
    ADD CONSTRAINT stories_audience_matches_surface CHECK (
        (channel_id IS NULL AND conversation_id IS NULL AND audience IN ('contacts', 'public'))
     OR (channel_id IS NOT NULL AND audience IN ('members', 'public'))
     OR (conversation_id IS NOT NULL AND audience = 'members')
    );

-- The feed filters on expiry first, then fans out per surface.
CREATE INDEX idx_stories_channel_active ON stories(channel_id, expires_at) WHERE channel_id IS NOT NULL;
CREATE INDEX idx_stories_conversation_active ON stories(conversation_id, expires_at) WHERE conversation_id IS NOT NULL;
CREATE INDEX idx_stories_public_active ON stories(expires_at) WHERE audience = 'public';

-- The visibility rule, defined ONCE. It previously lived in two places — the
-- feed query and the media-serving gate — with a comment asking that they be
-- kept in step. Adding surfaces and audiences makes drift between them a
-- media-leak bug (the gate is what actually hands over bytes), so both callers
-- now share this function and cannot disagree.
CREATE FUNCTION story_visible_to(
    p_author_id       UUID,
    p_channel_id      UUID,
    p_conversation_id UUID,
    p_audience        TEXT,
    p_viewer          UUID
) RETURNS BOOLEAN AS $$
    SELECT
        -- Your own story is always yours, whatever its audience.
        p_author_id = p_viewer
        OR CASE
            -- Channel story: subscribers always. 'public' additionally reaches
            -- any signed-in user, but only while the CHANNEL is itself public —
            -- re-checked on every read, so making a channel private immediately
            -- withdraws its stories rather than leaving old ones exposed.
            WHEN p_channel_id IS NOT NULL THEN
                EXISTS (SELECT 1 FROM channel_members cm
                         WHERE cm.channel_id = p_channel_id AND cm.user_id = p_viewer)
                OR (p_audience = 'public'
                    AND EXISTS (SELECT 1 FROM channels c
                                 WHERE c.id = p_channel_id AND c.visibility = 'public'))

            -- Group story: members only. There is deliberately no outward path.
            WHEN p_conversation_id IS NOT NULL THEN
                EXISTS (SELECT 1 FROM conversation_members m
                         WHERE m.conversation_id = p_conversation_id AND m.user_id = p_viewer)

            -- User story, opted public: every signed-in account.
            WHEN p_audience = 'public' THEN TRUE

            -- User story, default: saved contacts, or someone you share a DM
            -- with. Unchanged from the pre-0052 rule.
            ELSE
                EXISTS (SELECT 1 FROM relationships r
                         WHERE r.user_id = p_viewer AND r.peer_id = p_author_id AND r.kind = 'contact')
                OR EXISTS (
                    SELECT 1 FROM conversation_members m1
                    JOIN conversation_members m2
                      ON m2.conversation_id = m1.conversation_id AND m2.user_id = p_author_id
                    JOIN conversations c ON c.id = m1.conversation_id AND c.kind = 'direct'
                    WHERE m1.user_id = p_viewer)
        END
$$ LANGUAGE SQL STABLE;

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin

DROP FUNCTION IF EXISTS story_visible_to(UUID, UUID, UUID, TEXT, UUID);

DROP INDEX IF EXISTS idx_stories_public_active;
DROP INDEX IF EXISTS idx_stories_conversation_active;
DROP INDEX IF EXISTS idx_stories_channel_active;

ALTER TABLE stories
    DROP CONSTRAINT IF EXISTS stories_audience_matches_surface,
    DROP CONSTRAINT IF EXISTS stories_single_surface;

ALTER TABLE stories
    DROP COLUMN IF EXISTS conversation_id,
    DROP COLUMN IF EXISTS channel_id,
    DROP COLUMN IF EXISTS audience;

-- +goose StatementEnd
