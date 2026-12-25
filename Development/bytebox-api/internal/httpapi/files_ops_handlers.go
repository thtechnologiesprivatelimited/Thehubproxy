package httpapi

import (
	"context"
	"net/http"
	"path/filepath"
	"strings"

	"github.com/google/uuid"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// copyName derives a non-clashing name for a duplicated file: "clip.mp4" →
// "clip (copy).mp4".
func copyName(name string) string {
	ext := filepath.Ext(name)
	return strings.TrimSuffix(name, ext) + " (copy)" + ext
}

// handleUpdateFile renames and/or moves a file. Body: {name?, folder_id?,
// to_root?}. Any subset may be present.
func (d *Deps) handleUpdateFile(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	var body struct {
		Name     *string `json:"name"`
		FolderID *string `json:"folder_id"`
		ToRoot   bool    `json:"to_root"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	cur, err := d.St.Q.GetFile(r.Context(), db.GetFileParams{ID: id, OwnerID: uid})
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "file not found")
		return
	}
	// Resolve the final name + destination folder up front so we can enforce a
	// unique file name (no two live files with the same name in one folder,
	// case-insensitive) BEFORE mutating anything.
	finalName := cur.Name
	if body.Name != nil {
		finalName = strings.TrimSpace(*body.Name)
		if finalName == "" {
			writeErr(w, http.StatusBadRequest, "invalid_input", "name cannot be empty")
			return
		}
	}
	moving := body.ToRoot || body.FolderID != nil
	dst := cur.FolderID
	if moving {
		dst = nil
		if !body.ToRoot && body.FolderID != nil && *body.FolderID != "" {
			fid, err := uuid.Parse(*body.FolderID)
			if err != nil {
				writeErr(w, http.StatusBadRequest, "invalid_id", "invalid folder id")
				return
			}
			if _, err := d.St.Q.GetFolder(r.Context(), db.GetFolderParams{ID: fid, OwnerID: uid}); err != nil {
				writeErr(w, http.StatusNotFound, "not_found", "destination folder not found")
				return
			}
			dst = &fid
		}
	}
	if exists, _ := d.St.Q.FileNameExists(r.Context(), db.FileNameExistsParams{
		OwnerID: uid, FolderID: dst, Name: finalName, ExcludeID: id,
	}); exists {
		writeErr(w, http.StatusConflict, "file_exists", "A file with this name already exists in this folder.")
		return
	}
	if body.Name != nil {
		if err := d.St.Q.RenameFile(r.Context(), db.RenameFileParams{ID: id, OwnerID: uid, Name: finalName}); err != nil {
			writeErr(w, http.StatusInternalServerError, "db_error", "could not rename file")
			return
		}
	}
	if moving {
		if err := d.St.Q.MoveFile(r.Context(), db.MoveFileParams{ID: id, OwnerID: uid, FolderID: dst}); err != nil {
			writeErr(w, http.StatusInternalServerError, "db_error", "could not move file")
			return
		}
	}
	f, err := d.St.Q.GetFile(r.Context(), db.GetFileParams{ID: id, OwnerID: uid})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load file")
		return
	}
	writeJSON(w, http.StatusOK, fileJSON(f))
}

// handleCopyFile duplicates a file into the same folder. The copy is a pure
// metadata operation: it bumps the shared blob's refcount (zero physical copy)
// and charges the caller's quota for the logical bytes.
func (d *Deps) handleCopyFile(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	src, err := d.St.Q.GetFile(r.Context(), db.GetFileParams{ID: id, OwnerID: uid})
	if err != nil || src.BlobSha256 == nil {
		writeErr(w, http.StatusNotFound, "not_found", "file not found")
		return
	}
	u, err := d.St.Q.GetUserByID(r.Context(), uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "account lookup failed")
		return
	}
	if !d.withinQuota(u, src.SizeBytes) {
		d.notify(r.Context(), uid, "storage", "Storage full", "Free up space or upgrade to copy more files.", "/account")
		writeErr(w, http.StatusRequestEntityTooLarge, "quota_exceeded", "not enough storage to copy this")
		return
	}
	_ = d.St.Q.IncrementBlobRefcount(r.Context(), *src.BlobSha256)
	f, err := d.commitFile(r, uid, src.FolderID, copyName(src.Name), *src.BlobSha256, src.SizeBytes, src.Kind, false)
	if err != nil {
		_, _ = d.St.Q.DecrementBlobRefcount(r.Context(), *src.BlobSha256)
		writeErr(w, http.StatusInternalServerError, "db_error", "could not copy file")
		return
	}
	writeJSON(w, http.StatusCreated, fileJSON(f))
}

// handleUpdateFolder renames and/or reparents a folder. Reparenting is guarded
// against cycles (a folder can't move into itself or its own subtree).
func (d *Deps) handleUpdateFolder(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	cur, err := d.St.Q.GetFolder(r.Context(), db.GetFolderParams{ID: id, OwnerID: uid})
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "folder not found")
		return
	}
	var body struct {
		Name     *string `json:"name"`
		ParentID *string `json:"parent_id"`
		ToRoot   bool    `json:"to_root"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if body.Name != nil {
		name := strings.TrimSpace(*body.Name)
		if name == "" {
			writeErr(w, http.StatusBadRequest, "invalid_input", "name cannot be empty")
			return
		}
		if exists, _ := d.St.Q.FolderNameExists(r.Context(), db.FolderNameExistsParams{
			OwnerID: uid, ParentID: cur.ParentID, Name: name, ExcludeID: id,
		}); exists {
			writeErr(w, http.StatusConflict, "folder_exists", "A folder with this name already exists.")
			return
		}
		if err := d.St.Q.RenameFolder(r.Context(), db.RenameFolderParams{ID: id, OwnerID: uid, Name: name}); err != nil {
			writeErr(w, http.StatusInternalServerError, "db_error", "could not rename folder")
			return
		}
	}
	if body.ToRoot || body.ParentID != nil {
		var dst *uuid.UUID
		if !body.ToRoot && body.ParentID != nil && *body.ParentID != "" {
			pid, err := uuid.Parse(*body.ParentID)
			if err != nil {
				writeErr(w, http.StatusBadRequest, "invalid_id", "invalid parent id")
				return
			}
			if pid == id || d.isDescendant(r.Context(), uid, id, pid) {
				writeErr(w, http.StatusBadRequest, "invalid_move", "cannot move a folder into itself or its own subtree")
				return
			}
			if _, err := d.St.Q.GetFolder(r.Context(), db.GetFolderParams{ID: pid, OwnerID: uid}); err != nil {
				writeErr(w, http.StatusNotFound, "not_found", "destination folder not found")
				return
			}
			dst = &pid
		}
		if err := d.St.Q.MoveFolder(r.Context(), db.MoveFolderParams{ID: id, OwnerID: uid, ParentID: dst}); err != nil {
			writeErr(w, http.StatusInternalServerError, "db_error", "could not move folder")
			return
		}
	}
	f, err := d.St.Q.GetFolder(r.Context(), db.GetFolderParams{ID: id, OwnerID: uid})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load folder")
		return
	}
	writeJSON(w, http.StatusOK, folderJSON(f))
}

// handleDeleteFolder recycles a folder and its entire live subtree (descendant
// folders + their files) into the bin. The 30-day janitor purges them later.
func (d *Deps) handleDeleteFolder(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	if _, err := d.St.Q.GetFolder(r.Context(), db.GetFolderParams{ID: id, OwnerID: uid}); err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "folder not found")
		return
	}
	// ?permanent=1 hard-deletes the folder + its whole subtree (including already-
	// trashed children), purging every file's blob + refunding quota. Used by the
	// recycle bin's "delete forever" on a folder.
	if r.URL.Query().Get("permanent") == "1" {
		var ids []uuid.UUID
		queue := []uuid.UUID{id}
		for i := 0; len(queue) > 0 && i < 10000; i++ {
			cur := queue[0]
			queue = queue[1:]
			ids = append(ids, cur)
			subs, _ := d.St.Q.ListSubfoldersAny(r.Context(), db.ListSubfoldersAnyParams{OwnerID: uid, ParentID: &cur})
			for _, s := range subs {
				queue = append(queue, s.ID)
			}
		}
		for _, fid := range ids {
			f := fid
			refs, _ := d.St.Q.ListFilesInFolderRefs(r.Context(), db.ListFilesInFolderRefsParams{OwnerID: uid, FolderID: &f})
			for _, ref := range refs {
				d.purgeFileRef(r.Context(), ref.ID, uid, ref.BlobSha256, ref.SizeBytes)
			}
		}
		// Delete deepest-first so a parent is never removed before its children.
		for i := len(ids) - 1; i >= 0; i-- {
			_ = d.St.Q.HardDeleteFolder(r.Context(), db.HardDeleteFolderParams{ID: ids[i], OwnerID: uid})
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}
	for _, fid := range d.collectFolderSubtree(r.Context(), uid, id) {
		f := fid
		_ = d.St.Q.SoftDeleteFilesInFolder(r.Context(), db.SoftDeleteFilesInFolderParams{FolderID: &f, OwnerID: uid})
		_ = d.St.Q.SoftDeleteFolder(r.Context(), db.SoftDeleteFolderParams{ID: f, OwnerID: uid})
	}
	w.WriteHeader(http.StatusNoContent)
}

// isDescendant reports whether `candidate` lives anywhere in `root`'s subtree by
// walking the parent chain upward. The depth cap also defends against any
// pre-existing cycle in the data.
func (d *Deps) isDescendant(ctx context.Context, owner, root, candidate uuid.UUID) bool {
	cur := &candidate
	for i := 0; cur != nil && i < 256; i++ {
		if *cur == root {
			return true
		}
		f, err := d.St.Q.GetFolder(ctx, db.GetFolderParams{ID: *cur, OwnerID: owner})
		if err != nil {
			return false
		}
		cur = f.ParentID
	}
	return false
}

// collectFolderSubtree returns root plus every live descendant folder id (BFS).
func (d *Deps) collectFolderSubtree(ctx context.Context, owner, root uuid.UUID) []uuid.UUID {
	out := []uuid.UUID{root}
	queue := []uuid.UUID{root}
	for len(queue) > 0 && len(out) < 10000 {
		cur := queue[0]
		queue = queue[1:]
		subs, err := d.St.Q.ListSubfolders(ctx, db.ListSubfoldersParams{OwnerID: owner, ParentID: &cur})
		if err != nil {
			continue
		}
		for _, s := range subs {
			out = append(out, s.ID)
			queue = append(queue, s.ID)
		}
	}
	return out
}
