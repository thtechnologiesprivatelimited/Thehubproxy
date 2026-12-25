-- name: ListRootFolders :many
SELECT * FROM folders
WHERE owner_id = $1 AND parent_id IS NULL AND deleted_at IS NULL
ORDER BY name;

-- name: ListSubfolders :many
SELECT * FROM folders
WHERE owner_id = $1 AND parent_id = $2 AND deleted_at IS NULL
ORDER BY name;

-- ListSubfoldersAny lists children regardless of trash state — used by the
-- folder-restore walk (the descendants it must un-delete are themselves trashed).
-- name: ListSubfoldersAny :many
SELECT * FROM folders
WHERE owner_id = $1 AND parent_id = $2
ORDER BY name;

-- name: GetFolder :one
SELECT * FROM folders WHERE id = $1 AND owner_id = $2 LIMIT 1;

-- name: CreateFolder :one
INSERT INTO folders (owner_id, parent_id, name)
VALUES ($1, $2, $3)
RETURNING *;

-- name: RenameFolder :exec
UPDATE folders SET name = $3 WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL;

-- name: MoveFolder :exec
UPDATE folders SET parent_id = sqlc.narg('parent_id')
WHERE id = sqlc.arg('id') AND owner_id = sqlc.arg('owner_id') AND deleted_at IS NULL;

-- name: SoftDeleteFolder :exec
UPDATE folders SET deleted_at = now() WHERE id = $1 AND owner_id = $2;

-- SoftDeleteFilesInFolder recycles every live file directly inside one folder.
-- The folder-delete handler walks the subtree in Go and calls this per node
-- (sqlc's analyzer doesn't support WITH RECURSIVE self-references).
-- name: SoftDeleteFilesInFolder :exec
UPDATE files SET deleted_at = now(), updated_at = now()
WHERE folder_id = $1 AND owner_id = $2 AND deleted_at IS NULL;

-- RestoreFolder lifts one folder out of the recycle bin. The handler walks the
-- subtree in Go (same BFS as delete) and calls this + RestoreFilesInFolder per node.
-- name: RestoreFolder :exec
UPDATE folders SET deleted_at = NULL WHERE id = $1 AND owner_id = $2;

-- name: RestoreFilesInFolder :exec
-- Same takedown guard as RestoreFile. This is the easier path to miss: restoring
-- a FOLDER bulk-restores every file inside it, so without this predicate an
-- owner could undo a file takedown by trashing and restoring its parent folder.
UPDATE files SET deleted_at = NULL, updated_at = now()
WHERE files.folder_id = $1 AND files.owner_id = $2 AND files.deleted_at IS NOT NULL
  AND NOT EXISTS (
        SELECT 1 FROM content_takedowns t
        WHERE t.target_kind = 'file' AND t.target_id = files.id
          AND t.reverted_at IS NULL);

-- name: SoftDeleteAllUserFolders :exec
UPDATE folders SET deleted_at = now()
WHERE owner_id = $1 AND deleted_at IS NULL;

-- FolderNameExists reports whether a LIVE folder with the same name already
-- exists in the same parent (case-insensitive). exclude_id skips the folder being
-- renamed. Powers the unique-folder-name guard.
-- name: FolderNameExists :one
SELECT EXISTS(
  SELECT 1 FROM folders
  WHERE owner_id = sqlc.arg('owner_id')
    AND parent_id IS NOT DISTINCT FROM sqlc.narg('parent_id')
    AND lower(name) = lower(sqlc.arg('name'))
    AND deleted_at IS NULL
    AND id <> sqlc.arg('exclude_id')
) AS exists;

-- name: ListTrashedFolders :many
SELECT * FROM folders
WHERE owner_id = $1 AND deleted_at IS NOT NULL
ORDER BY deleted_at DESC;

-- name: HardDeleteFolder :exec
DELETE FROM folders WHERE id = $1 AND owner_id = $2;
