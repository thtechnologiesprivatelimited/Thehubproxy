-- name: CreateStore :one
INSERT INTO stores (owner_id, token, name, description)
VALUES ($1, $2, $3, $4)
RETURNING *;

-- name: GetStoreByOwner :one
SELECT * FROM stores WHERE owner_id = $1 AND deleted_at IS NULL LIMIT 1;

-- name: GetStoreByToken :one
SELECT * FROM stores WHERE token = $1 AND deleted_at IS NULL LIMIT 1;

-- name: GetStoreByID :one
SELECT * FROM stores WHERE id = $1 AND deleted_at IS NULL LIMIT 1;

-- name: UpdateStore :one
UPDATE stores
SET name = $2, description = $3, updated_at = now()
WHERE owner_id = $1 AND deleted_at IS NULL
RETURNING *;

-- name: SetStoreAvatarBlob :exec
UPDATE stores SET avatar_blob = $2, updated_at = now() WHERE owner_id = $1;

-- name: SetStoreCoverBlob :exec
UPDATE stores SET cover_blob = $2, updated_at = now() WHERE owner_id = $1;

-- name: CreateStoreItem :one
INSERT INTO store_items (store_id, file_id, folder_id, title, description, price_coins)
VALUES ($1, $2, $3, $4, $5, $6)
RETURNING *;

-- name: GetStoreItem :one
-- Item + selling store in one read; the join is the authz anchor for both the
-- owner (management) and the buyer (purchase) paths.
SELECT si.*, s.owner_id AS seller_id, s.token AS store_token, s.name AS store_name
FROM store_items si
JOIN stores s ON s.id = si.store_id AND s.deleted_at IS NULL
WHERE si.id = $1 AND si.deleted_at IS NULL
LIMIT 1;

-- name: ListStoreItemsPublic :many
-- LEFT JOIN files: folder items carry NULL file columns. Items whose source
-- content was hard-deleted (both refs SET NULL) never show publicly.
SELECT si.*,
       f.kind AS file_kind,
       f.size_bytes AS file_size_bytes,
       COALESCE(f.poster_key IS NOT NULL, false)::bool AS has_poster
FROM store_items si
LEFT JOIN files f ON f.id = si.file_id AND f.deleted_at IS NULL
WHERE si.store_id = $1 AND si.active AND si.deleted_at IS NULL
  AND (si.file_id IS NOT NULL OR si.folder_id IS NOT NULL)
ORDER BY si.created_at DESC;

-- name: ListStoreItemsOwner :many
SELECT si.*,
       f.kind AS file_kind,
       f.size_bytes AS file_size_bytes,
       COALESCE(f.poster_key IS NOT NULL, false)::bool AS has_poster
FROM store_items si
LEFT JOIN files f ON f.id = si.file_id AND f.deleted_at IS NULL
WHERE si.store_id = $1 AND si.deleted_at IS NULL
ORDER BY si.created_at DESC;

-- name: UpdateStoreItem :one
UPDATE store_items si
SET title = $3, description = $4, price_coins = $5, active = $6, updated_at = now()
FROM stores s
WHERE si.id = $1 AND si.deleted_at IS NULL
  AND s.id = si.store_id AND s.owner_id = $2 AND s.deleted_at IS NULL
RETURNING si.*;

-- name: DelistStoreItem :execrows
UPDATE store_items si
SET deleted_at = now(), updated_at = now()
FROM stores s
WHERE si.id = $1 AND si.deleted_at IS NULL
  AND s.id = si.store_id AND s.owner_id = $2;

-- name: IncrementStoreItemSales :exec
UPDATE store_items SET sales_count = sales_count + 1, updated_at = now() WHERE id = $1;

-- name: CountActiveStoreItems :one
SELECT COUNT(*) FROM store_items WHERE store_id = $1 AND active AND deleted_at IS NULL;

-- name: StoreSalesTotals :one
SELECT COUNT(*) AS orders, COALESCE(SUM(seller_coins), 0)::bigint AS earned_coins
FROM market_orders WHERE store_id = $1;

-- name: UpsertStoreAccess :exec
INSERT INTO store_access (user_id, store_id) VALUES ($1, $2)
ON CONFLICT (user_id, store_id) DO NOTHING;

-- name: ListUnlockedStores :many
SELECT s.* FROM store_access sa
JOIN stores s ON s.id = sa.store_id AND s.deleted_at IS NULL
WHERE sa.user_id = $1 AND s.owner_id <> $1
ORDER BY sa.unlocked_at DESC;

-- name: BuyerOwnsItem :one
SELECT EXISTS(SELECT 1 FROM market_orders WHERE buyer_id = $1 AND item_id = $2) AS owns;

-- name: CreateMarketOrder :one
INSERT INTO market_orders (item_id, store_id, buyer_id, seller_id, price_coins, seller_coins, fee_coins, item_title, bonus_coins_used)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
RETURNING *;

-- name: InsertOrderFile :exec
INSERT INTO market_order_files (order_id, file_id, src_file_id) VALUES ($1, $2, $3);

-- name: SetOrderDeliveredFolder :exec
UPDATE market_orders SET delivered_folder_id = $2 WHERE id = $1;

-- name: FindFolderByName :one
SELECT * FROM folders
WHERE owner_id = sqlc.arg('owner_id')
  AND parent_id IS NOT DISTINCT FROM sqlc.narg('parent_id')
  AND lower(name) = lower(sqlc.arg('name'))
  AND deleted_at IS NULL
LIMIT 1;

-- name: ListOrdersByBuyer :many
SELECT o.*, s.name AS store_name, s.token AS store_token
FROM market_orders o
JOIN stores s ON s.id = o.store_id
WHERE o.buyer_id = $1
ORDER BY o.created_at DESC;

-- name: ListOrdersByStore :many
SELECT o.*, u.display_name AS buyer_name, u.username AS buyer_username
FROM market_orders o
JOIN users u ON u.id = o.buyer_id
WHERE o.store_id = $1
ORDER BY o.created_at DESC;

-- name: ListOrderFiles :many
SELECT mof.file_id, f.name, f.kind, f.size_bytes, f.folder_id
FROM market_order_files mof
JOIN files f ON f.id = mof.file_id
WHERE mof.order_id = $1 AND f.deleted_at IS NULL
ORDER BY mof.id;

-- name: ListLiveFilesInFolder :many
-- Delivery enumeration: only committed, undeleted content is sellable.
SELECT * FROM files
WHERE folder_id = $1 AND owner_id = $2 AND deleted_at IS NULL AND blob_sha256 IS NOT NULL
ORDER BY created_at;

-- name: GetStoreItemFileByToken :one
-- Public poster path: the store token is the whole gate, like shares.
SELECT f.* FROM store_items si
JOIN stores s ON s.id = si.store_id AND s.deleted_at IS NULL
JOIN files f ON f.id = si.file_id AND f.deleted_at IS NULL
WHERE si.id = $1 AND s.token = $2 AND si.active AND si.deleted_at IS NULL
LIMIT 1;

-- name: CloneFileForUserInto :one
-- CloneFileForUser (files.sql) with a delivery destination: purchased content
-- lands inside the buyer's Purchases folder, not at root.
INSERT INTO files (owner_id, folder_id, name, blob_sha256, size_bytes, kind, status, poster_key, teaser_key, stream_key, duration_s)
SELECT sqlc.arg('owner_id'), sqlc.narg('folder_id'), src.name, src.blob_sha256, src.size_bytes, src.kind, 'ready', src.poster_key, src.teaser_key, src.stream_key, src.duration_s
FROM files src WHERE src.id = sqlc.arg('src_id') AND src.blob_sha256 IS NOT NULL
RETURNING *;
