-- name: CreateShare :one
INSERT INTO shares (owner_id, file_id, folder_id, token, password_hash, permission, expires_at, max_downloads)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
RETURNING *;

-- name: GetShareView :one
SELECT
    s.token,
    s.owner_id,
    s.permission,
    s.password_hash,
    s.expires_at,
    s.revoked_at,
    s.max_downloads,
    s.download_count,
    s.view_count,
    s.save_count,
    f.id          AS file_id,
    f.name        AS file_name,
    f.size_bytes  AS file_size_bytes,
    f.kind        AS file_kind,
    f.status      AS file_status,
    u.display_name AS owner_name,
    u.username     AS owner_username
FROM shares s
JOIN files f ON f.id = s.file_id
JOIN users u ON u.id = s.owner_id
WHERE s.token = $1
LIMIT 1;

-- GetShareMeta resolves a share by token WITHOUT requiring a file (works for both
-- file shares and folder shares). The public share-view handler uses this to
-- branch: file_id set → file preview; folder_id set → folder listing.
-- name: GetShareMeta :one
SELECT
    s.token,
    s.owner_id,
    s.permission,
    s.password_hash,
    s.expires_at,
    s.revoked_at,
    s.max_downloads,
    s.download_count,
    s.view_count,
    s.save_count,
    s.file_id,
    s.folder_id,
    u.display_name AS owner_name,
    u.username     AS owner_username
FROM shares s
JOIN users u ON u.id = s.owner_id
WHERE s.token = $1
LIMIT 1;

-- GetFolderByID fetches a folder regardless of owner (the public share view has
-- no authed caller). Soft-deleted folders are excluded.
-- name: GetFolderByID :one
SELECT * FROM folders WHERE id = $1 AND deleted_at IS NULL LIMIT 1;

-- ListSharedSubfolders lists the immediate live subfolders of a shared folder
-- for the public share view (owner-agnostic — the share token is the authz).
-- name: ListSharedSubfolders :many
SELECT id, name FROM folders
WHERE parent_id = $1 AND deleted_at IS NULL
ORDER BY name;

-- ListSharedFolderFiles lists the immediate live files of a shared folder for the
-- public share view (owner-agnostic — the share token is the authz).
-- name: ListSharedFolderFiles :many
SELECT id, name, size_bytes, kind, status FROM files
WHERE folder_id = $1 AND deleted_at IS NULL
ORDER BY created_at DESC;

-- name: IncrementShareView :exec
UPDATE shares SET view_count = view_count + 1 WHERE token = $1;

-- name: IncrementShareSave :exec
UPDATE shares SET save_count = save_count + 1 WHERE token = $1;

-- name: IncrementShareDownload :exec
UPDATE shares SET download_count = download_count + 1 WHERE token = $1;

-- name: RevokeShare :exec
UPDATE shares SET revoked_at = now() WHERE token = $1 AND owner_id = $2;

-- name: ListSharesByOwner :many
SELECT * FROM shares WHERE owner_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC;

-- name: ListSharesWithFile :many
SELECT
    s.token,
    s.permission,
    s.expires_at,
    s.view_count,
    s.save_count,
    s.download_count,
    s.max_downloads,
    f.name        AS file_name,
    f.kind        AS file_kind,
    f.size_bytes  AS file_size_bytes
FROM shares s
JOIN files f ON f.id = s.file_id
WHERE s.owner_id = $1 AND s.revoked_at IS NULL
ORDER BY s.created_at DESC;
