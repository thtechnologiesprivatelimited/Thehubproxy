// Package blobstore abstracts physical blob storage behind a small interface so
// the upload/dedup/serve code is identical whether bytes live on local disk
// (dev / single box) or in S3-compatible object storage (Cloudflare R2 in prod).
package blobstore

import (
	"context"
	"io"
	"time"
)

// Store is the minimal surface the API needs: write a blob by key, open it for
// reading (with range support via io.ReadSeekCloser), and delete it on GC.
type Store interface {
	// Put streams r to the given key and returns the bytes written. size is the
	// known content length (-1 if unknown); passing the real size lets S3-backed
	// stores stream with bounded memory instead of buffering the whole object.
	Put(ctx context.Context, key string, r io.Reader, size int64) (int64, error)
	// Open returns a seekable reader for range requests + the total size.
	Open(ctx context.Context, key string) (io.ReadSeekCloser, int64, error)
	// Delete removes a blob (called by refcount GC).
	Delete(ctx context.Context, key string) error
	// Backend identifies the implementation for the blobs.storage_backend column.
	Backend() string

	// PresignGet returns a time-limited URL that a client can GET directly
	// (bypassing this server), plus whether the backend supports it (false for
	// local disk → the caller must proxy the bytes itself). When set, mime and
	// downloadName are baked into the URL as response-content-type /
	// response-content-disposition overrides; inline picks inline vs attachment.
	PresignGet(ctx context.Context, key string, ttl time.Duration, mime, downloadName string, inline bool) (url string, supported bool, err error)
	// PresignPut returns a time-limited URL a client can PUT bytes to directly,
	// plus whether the backend supports it (false for local disk).
	PresignPut(ctx context.Context, key string, ttl time.Duration) (url string, supported bool, err error)
	// Stat returns the object's size and whether it exists (HeadObject) — used to
	// confirm a direct (presigned) upload actually landed before committing it.
	Stat(ctx context.Context, key string) (size int64, exists bool, err error)
}
