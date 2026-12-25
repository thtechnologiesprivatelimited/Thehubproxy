//go:build integration

// Takedown enforcement is a single choke point: taking a file down soft-deletes
// it, and every existing read query already carries `AND deleted_at IS NULL`.
// That is only safe if the owner cannot simply un-delete it, so the four paths
// that could resurrect or destroy a trashed file all carry a NOT EXISTS guard
// against content_takedowns.
//
// These tests exist because the guard is invisible at the call site — a handler
// calling RestoreFile looks identical whether or not the predicate is there, and
// a regression would silently restore moderated content with no error anywhere.
package store_test

import (
	"context"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// takenDownFile creates an owned file inside a folder, trashes it, and puts an
// active takedown on it. Returns (fileID, folderID).
func takenDownFile(t *testing.T, pool *pgxpool.Pool, owner uuid.UUID) (uuid.UUID, uuid.UUID) {
	t.Helper()
	ctx := context.Background()
	q := db.New(pool)

	folderID := uuid.New()
	if _, err := pool.Exec(ctx,
		`INSERT INTO folders (id, owner_id, name) VALUES ($1, $2, 'f')`, folderID, owner); err != nil {
		t.Fatalf("create folder: %v", err)
	}
	sha := uuid.NewString()
	if _, err := pool.Exec(ctx,
		`INSERT INTO blobs (sha256, size_bytes, object_key, storage_backend, mime, refcount)
		 VALUES ($1, 10, $1, 'local', 'video/mp4', 1)`, sha); err != nil {
		t.Fatalf("create blob: %v", err)
	}
	fileID := uuid.New()
	if _, err := pool.Exec(ctx,
		`INSERT INTO files (id, owner_id, folder_id, name, blob_sha256, size_bytes, kind, status, deleted_at)
		 VALUES ($1, $2, $3, 'bad.mp4', $4, 10, 'video', 'ready', now())`,
		fileID, owner, folderID, sha); err != nil {
		t.Fatalf("create file: %v", err)
	}
	td, err := q.CreateTakedown(ctx, db.CreateTakedownParams{
		TargetKind: "file", TargetID: fileID, OwnerID: &owner, Reason: "csam", Actor: "break_glass",
	})
	if err != nil {
		t.Fatalf("CreateTakedown: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `DELETE FROM content_takedowns WHERE id = $1`, td.ID)
		_, _ = pool.Exec(ctx, `DELETE FROM files WHERE id = $1`, fileID)
		_, _ = pool.Exec(ctx, `DELETE FROM folders WHERE id = $1`, folderID)
		_, _ = pool.Exec(ctx, `DELETE FROM blobs WHERE sha256 = $1`, sha)
	})
	return fileID, folderID
}

func isDeleted(t *testing.T, pool *pgxpool.Pool, fileID uuid.UUID) bool {
	t.Helper()
	var deleted bool
	if err := pool.QueryRow(context.Background(),
		`SELECT deleted_at IS NOT NULL FROM files WHERE id = $1`, fileID).Scan(&deleted); err != nil {
		t.Fatalf("read deleted_at: %v", err)
	}
	return deleted
}

// Path 1: the owner restores the file directly from the recycle bin.
func TestTakedownBlocksDirectRestore(t *testing.T) {
	pool := testPool(t)
	q := db.New(pool)
	owner := newUser(t, pool)
	fileID, _ := takenDownFile(t, pool, owner)

	if err := q.RestoreFile(context.Background(), db.RestoreFileParams{ID: fileID, OwnerID: owner}); err != nil {
		t.Fatalf("RestoreFile returned an error: %v", err)
	}
	if !isDeleted(t, pool, fileID) {
		t.Fatal("taken-down file was restored from the recycle bin")
	}
}

// Path 2: the owner restores the PARENT FOLDER, which bulk-restores its files.
// This is the path that is easy to miss.
func TestTakedownBlocksFolderRestore(t *testing.T) {
	pool := testPool(t)
	q := db.New(pool)
	owner := newUser(t, pool)
	fileID, folderID := takenDownFile(t, pool, owner)

	if err := q.RestoreFilesInFolder(context.Background(), db.RestoreFilesInFolderParams{
		FolderID: &folderID, OwnerID: owner,
	}); err != nil {
		t.Fatalf("RestoreFilesInFolder returned an error: %v", err)
	}
	if !isDeleted(t, pool, fileID) {
		t.Fatal("taken-down file was restored via its parent folder")
	}
}

// Path 3: the recycle bin must not list the file at all.
func TestTakedownHiddenFromTrashListing(t *testing.T) {
	pool := testPool(t)
	q := db.New(pool)
	owner := newUser(t, pool)
	fileID, _ := takenDownFile(t, pool, owner)

	rows, err := q.ListTrashedFilesTopLevel(context.Background(), owner)
	if err != nil {
		t.Fatalf("ListTrashedFilesTopLevel: %v", err)
	}
	for _, f := range rows {
		if f.ID == fileID {
			t.Fatal("taken-down file is visible in the owner's recycle bin")
		}
	}
}

// Path 4: emptying the trash must not hard-delete the evidence.
func TestTakedownSurvivesEmptyTrash(t *testing.T) {
	pool := testPool(t)
	q := db.New(pool)
	owner := newUser(t, pool)
	fileID, _ := takenDownFile(t, pool, owner)

	refs, err := q.ListTrashedFileRefs(context.Background(), owner)
	if err != nil {
		t.Fatalf("ListTrashedFileRefs: %v", err)
	}
	for _, r := range refs {
		if r.ID == fileID {
			t.Fatal("taken-down file is in the empty-trash purge set -- the owner could destroy the evidence")
		}
	}
}

// The guard must be scoped to the takedown, not a blanket block: once reverted,
// every one of those paths works again.
func TestRevertedTakedownRestoresNormalBehaviour(t *testing.T) {
	pool := testPool(t)
	q := db.New(pool)
	ctx := context.Background()
	owner := newUser(t, pool)
	fileID, _ := takenDownFile(t, pool, owner)

	td, err := q.GetActiveTakedown(ctx, db.GetActiveTakedownParams{TargetKind: "file", TargetID: fileID})
	if err != nil {
		t.Fatalf("GetActiveTakedown: %v", err)
	}
	if err := q.RevertTakedown(ctx, db.RevertTakedownParams{RevertedBy: "break_glass", ID: td.ID}); err != nil {
		t.Fatalf("RevertTakedown: %v", err)
	}

	if err := q.RestoreFile(ctx, db.RestoreFileParams{ID: fileID, OwnerID: owner}); err != nil {
		t.Fatalf("RestoreFile after revert: %v", err)
	}
	if isDeleted(t, pool, fileID) {
		t.Fatal("file could not be restored even after the takedown was reverted")
	}
}

// An unrelated trashed file must be unaffected by someone else's takedown.
func TestGuardDoesNotAffectOtherFiles(t *testing.T) {
	pool := testPool(t)
	q := db.New(pool)
	ctx := context.Background()
	owner := newUser(t, pool)

	// One taken-down file, and one ordinary trashed file for the same owner.
	takenDownFile(t, pool, owner)

	sha := uuid.NewString()
	if _, err := pool.Exec(ctx,
		`INSERT INTO blobs (sha256, size_bytes, object_key, storage_backend, mime, refcount)
		 VALUES ($1, 10, $1, 'local', 'image/png', 1)`, sha); err != nil {
		t.Fatalf("create blob: %v", err)
	}
	okID := uuid.New()
	if _, err := pool.Exec(ctx,
		`INSERT INTO files (id, owner_id, name, blob_sha256, size_bytes, kind, status, deleted_at)
		 VALUES ($1, $2, 'fine.png', $3, 10, 'image', 'ready', now())`, okID, owner, sha); err != nil {
		t.Fatalf("create file: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `DELETE FROM files WHERE id = $1`, okID)
		_, _ = pool.Exec(ctx, `DELETE FROM blobs WHERE sha256 = $1`, sha)
	})

	if err := q.RestoreFile(ctx, db.RestoreFileParams{ID: okID, OwnerID: owner}); err != nil {
		t.Fatalf("RestoreFile: %v", err)
	}
	if isDeleted(t, pool, okID) {
		t.Fatal("an unrelated file could not be restored -- the guard is over-broad")
	}
}
