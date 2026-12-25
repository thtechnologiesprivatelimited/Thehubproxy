-- +goose Up
-- +goose StatementBegin

-- Per-link name and join-approval (BUG_032, the "approval" half of free link
-- management).
--
-- approve_new_members is PER LINK, not per channel: channels.join_approval
-- already gates the channel as a whole, and the point of this one is to hand
-- out a link that queues its joiners for review while the channel's other links
-- keep admitting people directly. A join is therefore queued when EITHER is on.
ALTER TABLE channel_invites
    ADD COLUMN name                TEXT    NOT NULL DEFAULT '',
    ADD COLUMN approve_new_members BOOLEAN NOT NULL DEFAULT false;

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin

ALTER TABLE channel_invites
    DROP COLUMN IF EXISTS approve_new_members,
    DROP COLUMN IF EXISTS name;

-- +goose StatementEnd
