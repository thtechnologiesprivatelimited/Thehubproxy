-- +goose Up
-- +goose StatementBegin

-- A user's own stickers.
--
-- Deliberately NOT modelled as shared sets yet. Sending a message already
-- requires the sender to own the file (resolveOwnedFileIDs), so a personal
-- sticker is sendable with no change to that rule, while a shared pack needs an
-- ownership exemption on the send path and a curation/moderation story for
-- whatever people upload. Personal packs are the useful half and carry none of
-- that; a `set_id` column and a sticker_sets table extend this when shared packs
-- are actually wanted.
--
-- The image lives in `files` like any other upload, so storage, dedup, quota and
-- serving all already work. This table only records that a file is a sticker.
CREATE TABLE stickers (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    file_id    UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    -- The emoji this sticker stands for, Telegram-style. Optional: it drives
    -- search and grouping later, and an empty one is not worth blocking on.
    emoji      TEXT NOT NULL DEFAULT '',
    position   INT  NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    -- The same file twice in one pack is always a mistake, never a choice.
    UNIQUE (owner_id, file_id)
);

CREATE INDEX idx_stickers_owner ON stickers(owner_id, position, created_at);

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin

DROP TABLE IF EXISTS stickers;

-- +goose StatementEnd
