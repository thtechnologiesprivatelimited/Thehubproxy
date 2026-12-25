-- name: GetBlob :one
SELECT * FROM blobs WHERE sha256 = $1 LIMIT 1;

-- name: CreateBlob :one
INSERT INTO blobs (sha256, size_bytes, object_key, storage_backend, mime, refcount)
VALUES ($1, $2, $3, $4, $5, 1)
RETURNING *;

-- name: IncrementBlobRefcount :exec
UPDATE blobs SET refcount = refcount + 1 WHERE sha256 = $1;

-- name: DecrementBlobRefcount :one
UPDATE blobs SET refcount = GREATEST(refcount - 1, 0) WHERE sha256 = $1 RETURNING refcount;

-- name: DeleteBlob :exec
-- Called by GC once a blob's last file reference is gone. Guarded on refcount so
-- a racing increment can't strand a freshly-referenced blob.
DELETE FROM blobs WHERE sha256 = $1 AND refcount <= 0;
