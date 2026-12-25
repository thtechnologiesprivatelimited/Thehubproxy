package httpapi

import (
	"context"
	"time"

	"github.com/google/uuid"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// trashRetention is how long a soft-deleted (recycle-bin) file is kept before
// the janitor permanently purges it and releases its storage.
const trashRetention = 30 * 24 * time.Hour

// StartJanitor runs a background sweep that permanently deletes recycle-bin
// files older than the retention window, GC'ing their blobs. It runs once at
// boot and then daily until ctx is cancelled.
func (d *Deps) StartJanitor(ctx context.Context) {
	go func() {
		d.purgeExpiredTrash(ctx)
		t := time.NewTicker(24 * time.Hour)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				d.purgeExpiredTrash(ctx)
			}
		}
	}()
}

// StartChannelAutoDelete runs an hourly sweep that purges channel posts older
// than each channel's auto-delete window (0 = off). Runs once at boot, then
// hourly until ctx is cancelled.
func (d *Deps) StartChannelAutoDelete(ctx context.Context) {
	go func() {
		d.purgeAutoDeletePosts(ctx)
		t := time.NewTicker(1 * time.Hour)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				d.purgeAutoDeletePosts(ctx)
			}
		}
	}()
}

func (d *Deps) purgeAutoDeletePosts(ctx context.Context) {
	n, err := d.St.Q.PurgeExpiredChannelPosts(ctx)
	if err != nil {
		d.Log.Warn("auto-delete: purge failed", "err", err)
		return
	}
	if n > 0 {
		d.Log.Info("auto-delete: purged channel posts", "count", n)
	}
}

func (d *Deps) purgeExpiredTrash(ctx context.Context) {
	cutoff := time.Now().Add(-trashRetention)
	rows, err := d.St.Q.ListExpiredTrashRefs(ctx, &cutoff)
	if err != nil {
		d.Log.Warn("janitor: list expired trash failed", "err", err)
		return
	}
	for _, row := range rows {
		d.purgeFileRef(ctx, row.ID, row.OwnerID, row.BlobSha256, row.SizeBytes)
	}
	if len(rows) > 0 {
		d.Log.Info("janitor: purged expired trash", "count", len(rows))
	}
}

// purgeFileRef permanently removes one file row, refunds the owner's logical
// bytes, and GCs the underlying blob when its last reference is gone. Best
// effort: a failure on one step never blocks the rest of a sweep.
func (d *Deps) purgeFileRef(ctx context.Context, id, owner uuid.UUID, sha *string, size int64) {
	if err := d.St.Q.HardDeleteFile(ctx, db.HardDeleteFileParams{ID: id, OwnerID: owner}); err != nil {
		return
	}
	_ = d.St.Q.SubUsedBytes(ctx, db.SubUsedBytesParams{ID: owner, UsedBytes: size})
	if sha == nil {
		return
	}
	n, err := d.St.Q.DecrementBlobRefcount(ctx, *sha)
	if err != nil || n > 0 {
		return // still referenced by another file — keep the bytes
	}
	if blob, err := d.St.Q.GetBlob(ctx, *sha); err == nil {
		if derr := d.St.Q.DeleteBlob(ctx, *sha); derr == nil {
			_ = d.Blobs.Delete(ctx, blob.ObjectKey)
		}
	}
}

// releaseBlob drops one reference to a blob (e.g. when an avatar is replaced)
// and GCs it from storage once unreferenced.
func (d *Deps) releaseBlob(ctx context.Context, sha string) {
	n, err := d.St.Q.DecrementBlobRefcount(ctx, sha)
	if err != nil || n > 0 {
		return
	}
	if blob, err := d.St.Q.GetBlob(ctx, sha); err == nil {
		if derr := d.St.Q.DeleteBlob(ctx, sha); derr == nil {
			_ = d.Blobs.Delete(ctx, blob.ObjectKey)
		}
	}
}
