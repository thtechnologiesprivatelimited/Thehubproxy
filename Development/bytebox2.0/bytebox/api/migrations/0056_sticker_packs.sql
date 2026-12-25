-- +goose Up
-- +goose StatementBegin

-- Sticker PACKS, alongside the personal stickers table from 0055.
--
-- 0055 gave every user a single flat pack of their own uploads. That is the
-- "my stickers" drawer; this is the shop. A pack is a named, curated set that
-- exists independently of any one user, and installing it is a row in a join
-- table rather than a copy — so a 40-sticker pack costs one row per install,
-- not forty, and a correction to the pack reaches everyone who has it.
CREATE TABLE sticker_packs (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    -- Stable identifier for seeding: re-running a seed must update the pack it
    -- created last time rather than mint a second one beside it.
    slug       TEXT UNIQUE NOT NULL,
    title      TEXT NOT NULL,
    -- Attribution is not decoration. The sets worth seeding (Noto Emoji
    -- Animation, Twemoji, OpenMoji) are all licensed on condition of credit,
    -- so the credit travels with the pack rather than living in a doc nobody
    -- reads at ship time.
    author     TEXT NOT NULL DEFAULT '',
    licence    TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE sticker_pack_items (
    id       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    pack_id  UUID NOT NULL REFERENCES sticker_packs(id) ON DELETE CASCADE,
    file_id  UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    emoji    TEXT NOT NULL DEFAULT '',
    position INT  NOT NULL,
    UNIQUE (pack_id, position)
);
-- Lookup by file, for the download-authorization clause (WHERE file_id = $1).
CREATE INDEX idx_sticker_pack_items_file ON sticker_pack_items(file_id);

CREATE TABLE user_sticker_packs (
    user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    pack_id      UUID NOT NULL REFERENCES sticker_packs(id) ON DELETE CASCADE,
    installed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, pack_id)
);
-- "Trending" is install count, so the count query reads this index.
CREATE INDEX idx_user_sticker_packs_pack ON user_sticker_packs(pack_id);

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS user_sticker_packs;
DROP TABLE IF EXISTS sticker_pack_items;
DROP TABLE IF EXISTS sticker_packs;
-- +goose StatementEnd
