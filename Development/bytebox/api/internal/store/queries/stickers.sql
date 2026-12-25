-- ListMyStickers returns the caller's stickers, newest last so a freshly added
-- one lands where the picker scrolls to.
-- name: ListMyStickers :many
SELECT s.id, s.file_id, s.emoji, s.position, s.created_at, f.name, f.kind, f.size_bytes
FROM stickers s
JOIN files f ON f.id = s.file_id
WHERE s.owner_id = $1
ORDER BY s.position, s.created_at;

-- AddSticker records an owned file as a sticker. Re-adding the same file is a
-- no-op rather than an error: the user's intent ("I want this as a sticker") is
-- already satisfied.
-- name: AddSticker :one
INSERT INTO stickers (owner_id, file_id, emoji)
VALUES (sqlc.arg('owner_id'), sqlc.arg('file_id'), sqlc.arg('emoji'))
ON CONFLICT (owner_id, file_id) DO UPDATE SET emoji = EXCLUDED.emoji
RETURNING *;

-- name: DeleteSticker :execrows
DELETE FROM stickers WHERE id = sqlc.arg('id') AND owner_id = sqlc.arg('owner_id');

-- CountMyStickers backs the per-user cap.
-- name: CountMyStickers :one
SELECT count(*)::int FROM stickers WHERE owner_id = $1;

-- ── Sticker packs (the catalogue) ──────────────────────────────────────────

-- name: ListStickerPacks :many
-- Every pack, with its size, its install count and whether the caller has it.
-- Ordered by installs so the list is "trending" without a second endpoint, and
-- filtered by an optional title match so search is the same query.
SELECT p.id, p.slug, p.title, p.author, p.licence,
  (SELECT count(*) FROM sticker_pack_items i WHERE i.pack_id = p.id)::int AS item_count,
  (SELECT count(*) FROM user_sticker_packs u WHERE u.pack_id = p.id)::int AS installs,
  EXISTS (SELECT 1 FROM user_sticker_packs me WHERE me.pack_id = p.id AND me.user_id = sqlc.arg('user_id')) AS installed
FROM sticker_packs p
WHERE sqlc.arg('q')::text = '' OR p.title ILIKE '%' || sqlc.arg('q')::text || '%'
ORDER BY installs DESC, p.created_at DESC
LIMIT 100;

-- name: ListStickerPackItems :many
-- A pack's stickers in order. Used both for the browse preview (first few) and
-- for the installed drawer (all of them).
SELECT i.id, i.file_id, i.emoji, i.position, f.name
FROM sticker_pack_items i
JOIN files f ON f.id = i.file_id
WHERE i.pack_id = sqlc.arg('pack_id')
ORDER BY i.position
LIMIT sqlc.arg('lim');

-- name: ListInstalledPackStickers :many
-- Every sticker from every pack the caller has installed, pack by pack.
SELECT p.id AS pack_id, p.title AS pack_title, i.id, i.file_id, i.emoji, f.name
FROM user_sticker_packs u
JOIN sticker_packs p ON p.id = u.pack_id
JOIN sticker_pack_items i ON i.pack_id = p.id
JOIN files f ON f.id = i.file_id
WHERE u.user_id = sqlc.arg('user_id')
ORDER BY u.installed_at DESC, i.position;

-- name: InstallStickerPack :exec
-- Idempotent: installing a pack you already have is a no-op, not an error.
INSERT INTO user_sticker_packs (user_id, pack_id)
VALUES (sqlc.arg('user_id'), sqlc.arg('pack_id'))
ON CONFLICT (user_id, pack_id) DO NOTHING;

-- name: UninstallStickerPack :exec
DELETE FROM user_sticker_packs
WHERE user_id = sqlc.arg('user_id') AND pack_id = sqlc.arg('pack_id');

-- name: GetStickerPack :one
SELECT * FROM sticker_packs WHERE id = sqlc.arg('id');

-- name: GetPackStickerFile :one
-- A file that is in some sticker pack, looked up WITHOUT an owner.
--
-- The ordinary content route is owner-scoped, which is right for a vault and
-- wrong for a catalogue: pack stickers belong to the system account, so every
-- other user got a 404 and the shop rendered as broken images. Membership of a
-- pack is the authorization here — being in the catalogue is what makes a
-- sticker public.
SELECT f.id, f.name, f.kind, f.blob_sha256, f.updated_at
FROM files f
WHERE f.id = sqlc.arg('file_id')
  AND f.deleted_at IS NULL
  AND EXISTS (SELECT 1 FROM sticker_pack_items i WHERE i.file_id = f.id);
