package httpapi

import (
	"net/http"

	"github.com/google/uuid"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// handleRestoreFile pulls a file back out of the recycle bin.
func (d *Deps) handleRestoreFile(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	f, err := d.St.Q.GetAnyFile(r.Context(), db.GetAnyFileParams{ID: id, OwnerID: uid})
	if err != nil || f.DeletedAt == nil {
		writeErr(w, http.StatusNotFound, "not_found", "no trashed file to restore")
		return
	}
	if err := d.St.Q.RestoreFile(r.Context(), db.RestoreFileParams{ID: id, OwnerID: uid}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not restore file")
		return
	}
	restored, _ := d.St.Q.GetFile(r.Context(), db.GetFileParams{ID: id, OwnerID: uid})
	writeJSON(w, http.StatusOK, fileJSON(restored))
}

// handleRestoreFolder lifts a folder and its whole subtree back out of the
// recycle bin (folders + the files inside them). Symmetric to handleDeleteFolder.
func (d *Deps) handleRestoreFolder(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	f, err := d.St.Q.GetFolder(r.Context(), db.GetFolderParams{ID: id, OwnerID: uid})
	if err != nil || f.DeletedAt == nil {
		writeErr(w, http.StatusNotFound, "not_found", "no trashed folder to restore")
		return
	}
	// BFS over the subtree including trashed children (they were soft-deleted as
	// part of this folder), restoring each folder + the files directly inside it.
	queue := []uuid.UUID{id}
	for i := 0; len(queue) > 0 && i < 10000; i++ {
		cur := queue[0]
		queue = queue[1:]
		_ = d.St.Q.RestoreFolder(r.Context(), db.RestoreFolderParams{ID: cur, OwnerID: uid})
		_ = d.St.Q.RestoreFilesInFolder(r.Context(), db.RestoreFilesInFolderParams{FolderID: &cur, OwnerID: uid})
		subs, err := d.St.Q.ListSubfoldersAny(r.Context(), db.ListSubfoldersAnyParams{OwnerID: uid, ParentID: &cur})
		if err != nil {
			continue
		}
		for _, s := range subs {
			queue = append(queue, s.ID)
		}
	}
	restored, _ := d.St.Q.GetFolder(r.Context(), db.GetFolderParams{ID: id, OwnerID: uid})
	writeJSON(w, http.StatusOK, folderJSON(restored))
}

// handleRemoveFromBackup is the explicit "Remove from backup" — the only way to
// take a file out of the permanent vault. If the file is still live in Files we
// just un-flag it (kept in Files, gone from Restore). If it's a vault-only item
// (already deleted from Files) we purge it — hard-delete + blob GC + quota refund.
func (d *Deps) handleRemoveFromBackup(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	f, err := d.St.Q.GetAnyFile(r.Context(), db.GetAnyFileParams{ID: id, OwnerID: uid})
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "file not found")
		return
	}
	if f.BackedUpAt == nil {
		w.WriteHeader(http.StatusNoContent) // already out of the vault — idempotent
		return
	}
	if f.DeletedAt == nil {
		// Live in Files → just leave the vault.
		if err := d.St.Q.ClearFileBackedUp(r.Context(), db.ClearFileBackedUpParams{ID: id, OwnerID: uid}); err != nil {
			writeErr(w, http.StatusInternalServerError, "db_error", "could not update backup")
			return
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}
	// Vault-only (soft-deleted from Files) → purge for good and refund storage.
	d.purgeFileRef(r.Context(), f.ID, f.OwnerID, f.BlobSha256, f.SizeBytes)
	w.WriteHeader(http.StatusNoContent)
}

// handleEmptyTrash permanently deletes every trashed file for the caller and
// releases the underlying storage.
func (d *Deps) handleEmptyTrash(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	rows, err := d.St.Q.ListTrashedFileRefs(r.Context(), uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load trash")
		return
	}
	for _, row := range rows {
		d.purgeFileRef(r.Context(), row.ID, row.OwnerID, row.BlobSha256, row.SizeBytes)
	}
	writeJSON(w, http.StatusOK, map[string]any{"purged": len(rows)})
}
