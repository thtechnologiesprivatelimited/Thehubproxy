-- +goose Up
-- +goose StatementBegin

-- Pinning a channel, the way a conversation is already pinnable.
--
-- The pin belongs to the MEMBER, not the channel: one subscriber keeping a
-- channel at the top of their list says nothing about anyone else's ordering.
-- That is why this is a column on channel_members and not on channels, and it
-- mirrors conversation_members.pinned_at exactly so the two lists sort by the
-- same rule.
--
-- Nullable rather than a boolean + timestamp pair: NULL is "not pinned", and a
-- time is both the flag and the tiebreak when several are pinned.
ALTER TABLE channel_members ADD COLUMN pinned_at TIMESTAMPTZ;

-- The list query orders by this per user, so it is worth the index on the same
-- key the membership lookup already uses.
CREATE INDEX idx_channel_members_user_pinned ON channel_members(user_id, pinned_at DESC NULLS LAST);

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP INDEX IF EXISTS idx_channel_members_user_pinned;
ALTER TABLE channel_members DROP COLUMN IF EXISTS pinned_at;
-- +goose StatementEnd
