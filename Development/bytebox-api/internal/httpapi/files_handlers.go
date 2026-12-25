package httpapi

import (
	"net/http"
	"strings"

	"github.com/google/uuid"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

func fileJSON(f db.File) map[string]any {
	return map[string]any{
		"id":           f.ID,
		"name":         f.Name,
		"folder_id":    f.FolderID,
		"blob_sha256":  f.BlobSha256,
		"size_bytes":   f.SizeBytes,
		"kind":         f.Kind,
		"status":       f.Status,
		"starred":      f.Starred,
		"duration_s":   f.DurationS,
		"has_poster":   f.PosterKey != nil,
		"has_stream":   f.StreamKey != nil,
		"has_subtitle": f.SubtitleKey != nil,
		"created_at":   f.CreatedAt,
		"updated_at":   f.UpdatedAt,
		"backed_up_at": f.BackedUpAt,
	}
}

func folderJSON(f db.Folder) map[string]any {
	return map[string]any{
		"id":         f.ID,
		"name":       f.Name,
		"parent_id":  f.ParentID,
		"created_at": f.CreatedAt,
	}
}

func filesOut(fs []db.File) []map[string]any {
	out := make([]map[string]any, 0, len(fs))
	for _, f := range fs {
		out = append(out, fileJSON(f))
	}
	return out
}

func foldersOut(fs []db.Folder) []map[string]any {
	out := make([]map[string]any, 0, len(fs))
	for _, f := range fs {
		out = append(out, folderJSON(f))
	}
	return out
}

// handleListFiles powers the file manager: returns both folders and files for a
// location (root when ?folder is omitted).
func (d *Deps) handleListFiles(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	folderParam := strings.TrimSpace(r.URL.Query().Get("folder"))

	if folderParam == "" {
		folders, err := d.St.Q.ListRootFolders(r.Context(), uid)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "db_error", "could not list folders")
			return
		}
		files, err := d.St.Q.ListRootFiles(r.Context(), uid)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "db_error", "could not list files")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"folder_id": nil, "folders": foldersOut(folders), "files": filesOut(files)})
		return
	}

	fid, err := uuid.Parse(folderParam)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "invalid folder id")
		return
	}
	folders, err := d.St.Q.ListSubfolders(r.Context(), db.ListSubfoldersParams{OwnerID: uid, ParentID: &fid})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not list folders")
		return
	}
	files, err := d.St.Q.ListFilesInFolder(r.Context(), db.ListFilesInFolderParams{OwnerID: uid, FolderID: &fid})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not list files")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"folder_id": fid, "folders": foldersOut(folders), "files": filesOut(files)})
}

func (d *Deps) handleRecentFiles(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	files, err := d.St.Q.ListRecentFiles(r.Context(), db.ListRecentFilesParams{OwnerID: uid, Limit: queryInt(r, "limit", 50)})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not list files")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"files": filesOut(files)})
}

// handleMediaFiles lists the permanent backup vault — every backed-up file of any
// kind, INCLUDING ones deleted from Files — powering the Backup → Restore picker.
func (d *Deps) handleMediaFiles(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	files, err := d.St.Q.ListVaultFiles(r.Context(), db.ListVaultFilesParams{OwnerID: uid, Limit: queryInt(r, "limit", 2000)})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not list media")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"files": filesOut(files)})
}

func (d *Deps) handleStarredFiles(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	files, err := d.St.Q.ListStarredFiles(r.Context(), uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not list files")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"files": filesOut(files)})
}

func (d *Deps) handleTrash(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	// Top-level view: files inside a trashed folder come back with the folder, so
	// the recycle bin lists one entry per deleted item, not a folder + all its files.
	files, err := d.St.Q.ListTrashedFilesTopLevel(r.Context(), uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not list trash")
		return
	}
	folders, _ := d.St.Q.ListTrashedFolders(r.Context(), uid)
	writeJSON(w, http.StatusOK, map[string]any{"files": filesOut(files), "folders": foldersOut(folders)})
}

func (d *Deps) handleGetFile(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	f, err := d.St.Q.GetFile(r.Context(), db.GetFileParams{ID: id, OwnerID: uid})
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "file not found")
		return
	}
	writeJSON(w, http.StatusOK, fileJSON(f))
}

func (d *Deps) handleStarFile(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	var body struct {
		Starred bool `json:"starred"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if err := d.St.Q.SetFileStarred(r.Context(), db.SetFileStarredParams{ID: id, OwnerID: uid, Starred: body.Starred}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not update file")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"starred": body.Starred})
}

// handleDeleteFile soft-deletes a file into the recycle bin. With ?permanent=1
// it skips the bin and permanently purges the file, releasing storage (used by
// "delete forever" in the recycle bin).
func (d *Deps) handleDeleteFile(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	if r.URL.Query().Get("permanent") == "1" {
		f, err := d.St.Q.GetAnyFile(r.Context(), db.GetAnyFileParams{ID: id, OwnerID: uid})
		if err != nil {
			writeErr(w, http.StatusNotFound, "not_found", "file not found")
			return
		}
		d.purgeFileRef(r.Context(), f.ID, f.OwnerID, f.BlobSha256, f.SizeBytes)
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if err := d.St.Q.SoftDeleteFile(r.Context(), db.SoftDeleteFileParams{ID: id, OwnerID: uid}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not delete file")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (d *Deps) handleListFolders(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	parent := strings.TrimSpace(r.URL.Query().Get("parent"))
	if parent == "" {
		folders, err := d.St.Q.ListRootFolders(r.Context(), uid)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "db_error", "could not list folders")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"folders": foldersOut(folders)})
		return
	}
	pid, err := uuid.Parse(parent)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "invalid parent id")
		return
	}
	folders, err := d.St.Q.ListSubfolders(r.Context(), db.ListSubfoldersParams{OwnerID: uid, ParentID: &pid})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not list folders")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"folders": foldersOut(folders)})
}

func (d *Deps) handleCreateFolder(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	var body struct {
		Name     string  `json:"name"`
		ParentID *string `json:"parent_id"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	body.Name = strings.TrimSpace(body.Name)
	if body.Name == "" {
		writeErr(w, http.StatusBadRequest, "invalid_input", "folder name is required")
		return
	}
	var parent *uuid.UUID
	if body.ParentID != nil && *body.ParentID != "" {
		pid, err := uuid.Parse(*body.ParentID)
		if err != nil {
			writeErr(w, http.StatusBadRequest, "invalid_id", "invalid parent id")
			return
		}
		parent = &pid
	}
	if exists, _ := d.St.Q.FolderNameExists(r.Context(), db.FolderNameExistsParams{
		OwnerID: uid, ParentID: parent, Name: body.Name, ExcludeID: uuid.Nil,
	}); exists {
		writeErr(w, http.StatusConflict, "folder_exists", "A folder with this name already exists.")
		return
	}
	f, err := d.St.Q.CreateFolder(r.Context(), db.CreateFolderParams{OwnerID: uid, ParentID: parent, Name: body.Name})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not create folder")
		return
	}
	writeJSON(w, http.StatusCreated, folderJSON(f))
}
