-- name: ListRootFiles :many
SELECT * FROM files
WHERE owner_id = $1 AND folder_id IS NULL AND deleted_at IS NULL
ORDER BY created_at DESC;

-- name: ListFilesInFolder :many
SELECT * FROM files
WHERE owner_id = $1 AND folder_id = $2 AND deleted_at IS NULL
ORDER BY created_at DESC;

-- name: ListRecentFiles :many
SELECT * FROM files
WHERE owner_id = $1 AND deleted_at IS NULL
ORDER BY created_at DESC
LIMIT $2;

-- name: ListStarredFiles :many
SELECT * FROM files
WHERE owner_id = $1 AND starred AND deleted_at IS NULL
ORDER BY created_at DESC;

-- name: ListMediaFiles :many
-- Backed-up photos and videos across the whole account, for the restore picker.
SELECT * FROM files
WHERE owner_id = $1 AND deleted_at IS NULL
  AND kind IN ('image', 'video')
ORDER BY created_at DESC
LIMIT $2;

-- name: ListVaultFiles :many
-- The permanent backup vault: every backed-up file of ANY kind, INCLUDING ones
-- soft-deleted from Files (still restorable). Powers the Restore screen.
SELECT * FROM files
WHERE owner_id = $1 AND backed_up_at IS NOT NULL
ORDER BY backed_up_at DESC
LIMIT $2;

-- name: GetVaultFile :one
-- Fetch an owned file for download/streaming that is EITHER live OR in the vault
-- (soft-deleted but backed up) — so a deleted vault item can still be restored.
SELECT * FROM files
WHERE id = $1 AND owner_id = $2 AND (deleted_at IS NULL OR backed_up_at IS NOT NULL)
LIMIT 1;

-- name: SetFileBackedUp :one
-- Flag a file as part of the backup vault (idempotent).
UPDATE files SET backed_up_at = now(), updated_at = now()
WHERE id = $1 RETURNING *;

-- name: ClearFileBackedUp :exec
-- Remove a file from the vault (explicit "Remove from backup").
UPDATE files SET backed_up_at = NULL, updated_at = now()
WHERE id = $1 AND owner_id = $2;

-- name: ClearAllUserBackedUp :exec
-- Drop vault protection from all of a user's files — used by account deletion so
-- the janitor can then purge everything (vault permanence is account-scoped).
UPDATE files SET backed_up_at = NULL WHERE owner_id = $1 AND backed_up_at IS NOT NULL;

-- name: MarkBackedUpByBlobs :exec
-- Flag every live file the owner already has for these content hashes — used by
-- the backup flow to add content the server already holds (skipped by check-batch)
-- into the vault without re-uploading.
UPDATE files SET backed_up_at = now(), updated_at = now()
WHERE owner_id = sqlc.arg('owner_id') AND deleted_at IS NULL
  AND blob_sha256 = ANY(sqlc.arg('hashes')::text[]) AND backed_up_at IS NULL;

-- name: SumBackupBytes :one
-- Total logical bytes in the vault (for the "Backup storage" indicator).
SELECT COALESCE(SUM(size_bytes), 0)::bigint FROM files
WHERE owner_id = $1 AND backed_up_at IS NOT NULL;

-- name: CreateFile :one
INSERT INTO files (owner_id, folder_id, name, blob_sha256, size_bytes, kind, status)
VALUES ($1, $2, $3, $4, $5, $6, $7)
RETURNING *;

-- name: GetFile :one
SELECT * FROM files WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL LIMIT 1;

-- name: GetUserFileByBlob :one
-- The user's existing live file for a blob, if any. Lets the hash-first probe be
-- idempotent: a reinstall/new-device re-backup re-links the existing file instead
-- of creating a duplicate row for content the user already has.
SELECT * FROM files
WHERE owner_id = $1 AND blob_sha256 = $2 AND deleted_at IS NULL
ORDER BY created_at ASC
LIMIT 1;

-- HasUserFilesByBlobs powers incremental backup: given a batch of content hashes,
-- return the subset the user ALREADY has as live files, so the client can skip them
-- in one round-trip instead of probing each file. Indexed by idx_files_blob.
-- name: HasUserFilesByBlobs :many
SELECT DISTINCT blob_sha256 FROM files
WHERE owner_id = sqlc.arg('owner_id')
  AND deleted_at IS NULL
  AND blob_sha256 = ANY(sqlc.arg('hashes')::text[]);

-- name: GetFileByID :one
SELECT * FROM files WHERE id = $1 AND deleted_at IS NULL LIMIT 1;

-- name: FileAccessibleByUser :one
-- True if the user owns the file OR can see it via any conversation they belong
-- to OR any channel they can view. Lets a user share/forward a file they RECEIVED
-- (not just files they uploaded) by cloning it into their own vault first.
SELECT EXISTS (
    SELECT 1 FROM files f
    WHERE f.id = sqlc.arg('file_id') AND f.owner_id = sqlc.arg('user_id') AND f.deleted_at IS NULL
    UNION ALL
    SELECT 1 FROM messages m
    JOIN conversation_members cm ON cm.conversation_id = m.conversation_id
    WHERE cm.user_id = sqlc.arg('user_id')
      AND (m.file_id = sqlc.arg('file_id')
           OR EXISTS (SELECT 1 FROM message_attachments ma WHERE ma.message_id = m.id AND ma.file_id = sqlc.arg('file_id')))
    UNION ALL
    SELECT 1 FROM channel_posts p
    JOIN channels c ON c.id = p.channel_id
    WHERE (c.visibility = 'public' OR EXISTS (SELECT 1 FROM channel_members cm2 WHERE cm2.channel_id = c.id AND cm2.user_id = sqlc.arg('user_id')))
      AND (p.file_id = sqlc.arg('file_id')
           OR EXISTS (SELECT 1 FROM channel_post_attachments pa WHERE pa.post_id = p.id AND pa.file_id = sqlc.arg('file_id')))
    UNION ALL
    -- Any sticker in a pack, to every signed-in user. Packs are catalogue
    -- content: the browse screen has to render previews of packs you have NOT
    -- installed, so gating on installation would leave the shop showing rows of
    -- broken images. Sending one still clones it into the sender's own vault
    -- through the normal path, so quota and ownership are unchanged.
    SELECT 1 FROM sticker_pack_items spi WHERE spi.file_id = sqlc.arg('file_id')
) AS ok;

-- name: CloneFileForUser :one
-- Copy a file's metadata into a NEW row owned by the given user, referencing the
-- same content blob (no data copy — blobs are content-addressed). Carries the
-- video derivatives (poster/teaser/stream/duration) so thumbnails keep working.
INSERT INTO files (owner_id, name, blob_sha256, size_bytes, kind, status, poster_key, teaser_key, stream_key, duration_s)
SELECT sqlc.arg('owner_id'), src.name, src.blob_sha256, src.size_bytes, src.kind, 'ready', src.poster_key, src.teaser_key, src.stream_key, src.duration_s
FROM files src WHERE src.id = sqlc.arg('src_id') AND src.blob_sha256 IS NOT NULL
RETURNING *;

-- name: SetSubtitleKey :exec
UPDATE files SET subtitle_key = $2, updated_at = now() WHERE id = $1 AND owner_id = $3;

-- name: SetVideoAssets :exec
UPDATE files
SET poster_key = $2, teaser_key = $3, stream_key = $4, duration_s = $5,
    status = 'ready', updated_at = now()
WHERE id = $1;

-- name: MarkFileFailed :exec
UPDATE files SET status = 'failed', updated_at = now() WHERE id = $1;

-- name: SetFileStarred :exec
UPDATE files SET starred = $3, updated_at = now() WHERE id = $1 AND owner_id = $2;

-- name: SoftDeleteFile :exec
UPDATE files SET deleted_at = now(), updated_at = now() WHERE id = $1 AND owner_id = $2;

-- name: ListTrashedFiles :many
SELECT * FROM files
WHERE owner_id = $1 AND deleted_at IS NOT NULL
ORDER BY deleted_at DESC;

-- name: RenameFile :exec
UPDATE files SET name = $3, updated_at = now()
WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL;

-- name: MoveFile :exec
UPDATE files SET folder_id = sqlc.narg('folder_id'), updated_at = now()
WHERE id = sqlc.arg('id') AND owner_id = sqlc.arg('owner_id') AND deleted_at IS NULL;

-- name: RestoreFile :exec
-- A file under an active moderation takedown must not come back out of the
-- recycle bin. Takedown is enforced by soft-deleting the file (every read query
-- already carries `AND deleted_at IS NULL`), so without this predicate the
-- owner could simply undo it from their own trash. See migration 0047.
-- Outer columns are table-qualified: the correlated subquery brings
-- content_takedowns.id/owner_id into scope and sqlc's parser reports a bare
-- `id`/`owner_id` as ambiguous, failing codegen.
UPDATE files SET deleted_at = NULL, updated_at = now()
WHERE files.id = $1 AND files.owner_id = $2
  AND NOT EXISTS (
        SELECT 1 FROM content_takedowns t
        WHERE t.target_kind = 'file' AND t.target_id = files.id
          AND t.reverted_at IS NULL);

-- GetAnyFile fetches an owned file regardless of soft-delete state (used by the
-- recycle bin to restore or permanently delete a trashed file).
-- name: GetAnyFile :one
SELECT * FROM files WHERE id = $1 AND owner_id = $2 LIMIT 1;

-- name: HardDeleteFile :exec
DELETE FROM files WHERE id = $1 AND owner_id = $2;

-- TrashedFileRef is the minimal projection the GC needs to release storage.
-- name: ListTrashedFileRefs :many
-- Empty-trash purge set: excludes vault files (permanent — removed only via the
-- explicit "Remove from backup"), and excludes files under an active takedown so
-- the owner cannot destroy the evidence by emptying their trash. Purging a
-- taken-down file is an explicit admin action.
SELECT files.id, files.owner_id, files.blob_sha256, files.size_bytes FROM files
WHERE files.owner_id = $1 AND files.deleted_at IS NOT NULL AND files.backed_up_at IS NULL
  AND NOT EXISTS (
        SELECT 1 FROM content_takedowns t
        WHERE t.target_kind = 'file' AND t.target_id = files.id
          AND t.reverted_at IS NULL);

-- name: ListExpiredTrashRefs :many
-- Backup-vault files (backed_up_at IS NOT NULL) are permanent — never purged even
-- when soft-deleted, so their blob is never GC'd. Removing them is explicit only.
SELECT id, owner_id, blob_sha256, size_bytes FROM files
WHERE deleted_at IS NOT NULL AND deleted_at < $1 AND backed_up_at IS NULL
ORDER BY deleted_at
LIMIT 500;

-- SearchFiles powers the in-app search with optional type/date/size facets. An
-- empty/zero facet is treated as "no filter".
-- name: SearchFiles :many
SELECT * FROM files
WHERE owner_id = sqlc.arg('owner_id') AND deleted_at IS NULL
  AND (sqlc.arg('q')::text = '' OR name ILIKE '%' || sqlc.arg('q')::text || '%')
  AND (sqlc.arg('kind')::text = '' OR kind = sqlc.arg('kind')::text)
  AND (sqlc.narg('from')::timestamptz IS NULL OR created_at >= sqlc.narg('from')::timestamptz)
  AND (sqlc.narg('to')::timestamptz IS NULL OR created_at <= sqlc.narg('to')::timestamptz)
  AND (sqlc.arg('min_size')::bigint = 0 OR size_bytes >= sqlc.arg('min_size')::bigint)
  AND (sqlc.arg('max_size')::bigint = 0 OR size_bytes <= sqlc.arg('max_size')::bigint)
ORDER BY created_at DESC
LIMIT 200;

-- CountFilesByBlob finds duplicate files: any blob referenced by more than one of
-- the owner's live files. Powers Byte AI's "free up space" suggestion.
-- name: ListDuplicateGroups :many
SELECT blob_sha256, size_bytes, count(*)::bigint AS copies
FROM files
WHERE owner_id = $1 AND deleted_at IS NULL AND blob_sha256 IS NOT NULL
GROUP BY blob_sha256, size_bytes
HAVING count(*) > 1
ORDER BY size_bytes * (count(*) - 1) DESC
LIMIT 100;

-- name: SoftDeleteAllUserFiles :exec
-- Recycle every live file an account owns (account deletion). The janitor then
-- GCs them after the retention window, releasing blobs + used_bytes.
UPDATE files SET deleted_at = now(), updated_at = now()
WHERE owner_id = $1 AND deleted_at IS NULL;

-- ListTrashedFilesTopLevel returns recycled files EXCEPT those inside a folder
-- that is itself trashed (those return when their folder is restored) — so the
-- recycle bin shows one entry per deleted item, not a folder plus all its files.
-- name: ListTrashedFilesTopLevel :many
-- Recycle bin display: a backed-up file deleted from Files lives in the vault
-- (Restore), not the recycle bin, so it never clutters trash or lingers unpurgeable.
-- Taken-down files are hidden entirely rather than shown-but-unrestorable: the
-- owner does not get told which file was moderated, and there is no button that
-- silently fails.
SELECT f.* FROM files f
WHERE f.owner_id = $1 AND f.deleted_at IS NOT NULL AND f.backed_up_at IS NULL
  AND (f.folder_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM folders fo WHERE fo.id = f.folder_id AND fo.deleted_at IS NOT NULL))
  AND NOT EXISTS (
    SELECT 1 FROM content_takedowns t
    WHERE t.target_kind = 'file' AND t.target_id = f.id AND t.reverted_at IS NULL)
ORDER BY f.deleted_at DESC;

-- ListFilesInFolderRefs returns the GC projection for every file (any state)
-- directly inside a folder — used when permanently deleting a trashed folder.
-- name: ListFilesInFolderRefs :many
SELECT id, owner_id, blob_sha256, size_bytes FROM files WHERE owner_id = $1 AND folder_id = $2;

-- FileNameExists reports whether a LIVE file with the same name already exists
-- in the same folder (case-insensitive). exclude_id skips the file being renamed.
-- Powers the unique-file-name guard (mirrors FolderNameExists).
-- name: FileNameExists :one
SELECT EXISTS(
  SELECT 1 FROM files
  WHERE owner_id = sqlc.arg('owner_id')
    AND folder_id IS NOT DISTINCT FROM sqlc.narg('folder_id')
    AND lower(name) = lower(sqlc.arg('name'))
    AND deleted_at IS NULL
    AND id <> sqlc.arg('exclude_id')
) AS exists;

-- StorageByKind totals the caller's LIVE files per kind. This is the server-side
-- answer to "what is using my space": clients previously had to download every
-- file row and add it up themselves, which cost one row per file just to draw a
-- breakdown.
-- name: StorageByKind :many
SELECT kind,
       COALESCE(SUM(size_bytes), 0)::bigint AS bytes,
       COUNT(*)::bigint                     AS files
FROM files
WHERE owner_id = $1 AND deleted_at IS NULL
GROUP BY kind
ORDER BY bytes DESC;

-- StorageTrashed totals what is sitting in the recycle bin. Trashed files still
-- count against used_bytes until they are purged, so without this the per-kind
-- totals look like they disagree with the headline usage figure.
-- name: StorageTrashed :one
SELECT COALESCE(SUM(size_bytes), 0)::bigint AS bytes,
       COUNT(*)::bigint                     AS files
FROM files
WHERE owner_id = $1 AND deleted_at IS NOT NULL;

-- SetFilePoster records a generated thumbnail against a file the caller owns.
-- Shares the poster_key column with the video worker, so once an image has a
-- thumbnail it behaves exactly like a video poster everywhere else.
-- name: SetFilePoster :exec
UPDATE files SET poster_key = $2, updated_at = now()
WHERE id = $1 AND owner_id = $3;
