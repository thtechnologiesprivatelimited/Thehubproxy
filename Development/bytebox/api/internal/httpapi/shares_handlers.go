package httpapi

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/netsphereofficial-jpg/bytebox-api/internal/auth"
	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// Sharing is the growth loop AND the website's reason to exist: a public share
// link previews a file and funnels the visitor into the mobile app.

// handleCreateShare (authed) mints a share link for one of the caller's files.
func (d *Deps) handleCreateShare(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	var body struct {
		FileID       string `json:"file_id"`
		FolderID     string `json:"folder_id"`     // optional; share a folder instead of a file
		Permission   string `json:"permission"`    // view | download
		Password     string `json:"password"`      // optional
		ExpiresDays  int    `json:"expires_days"`  // optional, 0 = never
		MaxDownloads *int   `json:"max_downloads"` // optional, nil = unlimited
	}
	if !readJSON(w, r, &body) {
		return
	}
	// A share targets exactly one of a file or a folder. file_id takes precedence;
	// a folder share is created only when file_id is empty and folder_id is set.
	var fileID *uuid.UUID
	var folderID *uuid.UUID
	switch {
	case body.FileID != "":
		fid, err := uuid.Parse(body.FileID)
		if err != nil {
			writeErr(w, http.StatusBadRequest, "invalid_id", "valid file_id required")
			return
		}
		// Ownership check.
		if _, err := d.St.Q.GetFile(r.Context(), db.GetFileParams{ID: fid, OwnerID: uid}); err != nil {
			writeErr(w, http.StatusNotFound, "not_found", "file not found")
			return
		}
		fileID = &fid
	case body.FolderID != "":
		foid, err := uuid.Parse(body.FolderID)
		if err != nil {
			writeErr(w, http.StatusBadRequest, "invalid_id", "valid folder_id required")
			return
		}
		// Ownership check — GetFolder is scoped to owner_id.
		if _, err := d.St.Q.GetFolder(r.Context(), db.GetFolderParams{ID: foid, OwnerID: uid}); err != nil {
			writeErr(w, http.StatusNotFound, "not_found", "folder not found")
			return
		}
		folderID = &foid
	default:
		writeErr(w, http.StatusBadRequest, "invalid_id", "file_id or folder_id required")
		return
	}
	perm := body.Permission
	if perm != "download" {
		perm = "view"
	}
	var pwHash *string
	if body.Password != "" {
		h, _ := auth.HashPassword(body.Password)
		pwHash = &h
	}
	var expires *time.Time
	if body.ExpiresDays > 0 {
		t := time.Now().AddDate(0, 0, body.ExpiresDays)
		expires = &t
	}
	var maxDownloads *int32
	if body.MaxDownloads != nil {
		v := int32(*body.MaxDownloads)
		maxDownloads = &v
	}
	token := randomToken(16)
	sh, err := d.St.Q.CreateShare(r.Context(), db.CreateShareParams{
		OwnerID:      uid,
		FileID:       fileID,
		FolderID:     folderID,
		Token:        token,
		PasswordHash: pwHash,
		Permission:   perm,
		ExpiresAt:    expires,
		MaxDownloads: maxDownloads,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not create share")
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"token": sh.Token,
		"url":   strings.TrimRight(d.PublicWebURL, "/") + "/s/" + sh.Token,
	})
}

// handleListShares (authed) lists the caller's active share links for the
// Shared tab.
func (d *Deps) handleListShares(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	rows, err := d.St.Q.ListSharesWithFile(r.Context(), uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not list shares")
		return
	}
	out := make([]map[string]any, 0, len(rows))
	for _, s := range rows {
		out = append(out, map[string]any{
			"token":          s.Token,
			"permission":     s.Permission,
			"expires_at":     s.ExpiresAt,
			"view_count":     s.ViewCount,
			"save_count":     s.SaveCount,
			"download_count": s.DownloadCount,
			"max_downloads":  s.MaxDownloads,
			"url":            strings.TrimRight(d.PublicWebURL, "/") + "/s/" + s.Token,
			"file_name":      s.FileName,
			"file_kind":      s.FileKind,
			"file_size":      s.FileSizeBytes,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"shares": out})
}

// handleRevokeShare (authed) permanently disables one of the caller's share
// links. Idempotent — revoking an already-revoked or unknown token still 204s
// for the owner (the query is scoped to owner_id).
func (d *Deps) handleRevokeShare(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	token := chi.URLParam(r, "token")
	if err := d.St.Q.RevokeShare(r.Context(), db.RevokeShareParams{Token: token, OwnerID: uid}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not revoke link")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// handleViewShare (public, no auth) returns share + content metadata for the
// website's share-landing page. It never returns bytes — the page redirects the
// visitor into the app to actually open/save the content.
//
// A share targets either a single file (file_id) or a folder (folder_id). For a
// file share the response carries a "file" object plus preview/poster URLs; for
// a folder share it carries a "folder" object listing the folder's immediate
// children (subfolders + files) so the web/app can render a browsable listing.
func (d *Deps) handleViewShare(w http.ResponseWriter, r *http.Request) {
	token := chi.URLParam(r, "token")
	sv, err := d.St.Q.GetShareMeta(r.Context(), token)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "this link is invalid or was removed")
		return
	}
	if sv.RevokedAt != nil {
		writeErr(w, http.StatusGone, "revoked", "this link was revoked")
		return
	}
	if sv.ExpiresAt != nil && time.Now().After(*sv.ExpiresAt) {
		writeErr(w, http.StatusGone, "expired", "this link has expired")
		return
	}
	_ = d.St.Q.IncrementShareView(r.Context(), token)
	// Notify the owner on the FIRST open only (pre-increment count was 0) so a
	// popular link doesn't spam their inbox.
	if sv.ViewCount == 0 {
		d.notify(r.Context(), sv.OwnerID, "share", "Your shared link was opened",
			"Someone just opened a file you shared.", "/shares/"+token)
	}

	resp := map[string]any{
		"token":        sv.Token,
		"permission":   sv.Permission,
		"has_password": sv.PasswordHash != nil,
		// PRIVACY: this endpoint is UNAUTHENTICATED — owner_name is rendered on
		// the public share page, so a raw display_name here publishes the
		// sharer's phone number to the open internet. publicName falls back to
		// the @handle for any phone-/email-shaped name. Do not revert to
		// sv.OwnerName.
		"owner_name":      publicName(sv.OwnerName, sv.OwnerUsername),
		"preview_seconds": d.PreviewSeconds,
		"preview_url":     "",
		"poster_url":      "",
	}

	// Folder share: list the folder's immediate children.
	if sv.FolderID != nil {
		folder, err := d.St.Q.GetFolderByID(r.Context(), *sv.FolderID)
		if err != nil {
			writeErr(w, http.StatusNotFound, "not_found", "the shared folder is unavailable")
			return
		}
		subfolders, _ := d.St.Q.ListSharedSubfolders(r.Context(), sv.FolderID)
		childFiles, _ := d.St.Q.ListSharedFolderFiles(r.Context(), sv.FolderID)

		folderList := make([]map[string]any, 0, len(subfolders))
		for _, sf := range subfolders {
			folderList = append(folderList, map[string]any{
				"id":   sf.ID,
				"name": sf.Name,
			})
		}
		fileList := make([]map[string]any, 0, len(childFiles))
		for _, cf := range childFiles {
			fileList = append(fileList, map[string]any{
				"id":         cf.ID,
				"name":       cf.Name,
				"size_bytes": cf.SizeBytes,
				"kind":       cf.Kind,
				"status":     cf.Status,
			})
		}
		resp["folder"] = map[string]any{
			"id":         folder.ID,
			"name":       folder.Name,
			"subfolders": folderList,
			"files":      fileList,
		}
		writeJSON(w, http.StatusOK, resp)
		return
	}

	// File share: carry file metadata plus preview/poster URLs.
	if sv.FileID == nil {
		writeErr(w, http.StatusNotFound, "not_found", "this link has no content")
		return
	}

	// preview_url = the short teaser clip the website plays before gating to the
	// app; poster_url = the thumbnail. Both come from the transcode worker once a
	// video is processed. Empty until then — the web funnel falls back to a
	// bundled sample so the flow still works.
	base := strings.TrimRight(d.PublicAPIURL, "/")
	file, err := d.St.Q.GetFileByID(r.Context(), *sv.FileID)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "the shared file is unavailable")
		return
	}
	if file.TeaserKey != nil {
		resp["preview_url"] = base + "/v1/shares/" + token + "/teaser"
	}
	if file.PosterKey != nil {
		resp["poster_url"] = base + "/v1/shares/" + token + "/poster"
	}
	// Full-video stream (public, range-supported) — the complete video the link
	// promises. Only advertised for video/audio shares that aren't password-gated,
	// matching exactly what handleShareStream will actually serve (so the gate is
	// never merely cosmetic).
	if (file.Kind == "video" || file.Kind == "audio") && sv.PasswordHash == nil {
		resp["stream_url"] = base + "/v1/shares/" + token + "/stream"
	}
	resp["file"] = map[string]any{
		"id":         file.ID,
		"name":       file.Name,
		"size_bytes": file.SizeBytes,
		"kind":       file.Kind,
		"status":     file.Status,
	}
	writeJSON(w, http.StatusOK, resp)
}

// handleSaveShare (authed) is the "Save to my ByteBox" conversion — the growth
// loop. It copies a shared file into the saver's account by bumping the blob's
// refcount (zero physical copy) and creating a new files row. Charges logical
// bytes against the saver's quota.
func (d *Deps) handleSaveShare(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	token := chi.URLParam(r, "token")

	sv, err := d.St.Q.GetShareView(r.Context(), token)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "this link is invalid or was removed")
		return
	}
	if sv.RevokedAt != nil || (sv.ExpiresAt != nil && time.Now().After(*sv.ExpiresAt)) {
		writeErr(w, http.StatusGone, "expired", "this link is no longer available")
		return
	}
	// Enforce the optional download/save cap — a save is the share's "download".
	if sv.MaxDownloads != nil && sv.DownloadCount >= *sv.MaxDownloads {
		writeErr(w, http.StatusGone, "limit_reached", "this link has reached its save limit")
		return
	}
	// Password-protected shares must present the correct password to copy content.
	if sv.PasswordHash != nil {
		var body struct {
			Password string `json:"password"`
		}
		if r.Body != nil {
			_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16)).Decode(&body)
		}
		if !auth.CheckPassword(*sv.PasswordHash, body.Password) {
			writeErr(w, http.StatusUnauthorized, "password_required", "this share is password-protected")
			return
		}
	}

	file, err := d.St.Q.GetFileByID(r.Context(), sv.FileID)
	if err != nil || file.BlobSha256 == nil {
		writeErr(w, http.StatusNotFound, "not_found", "the shared file is unavailable")
		return
	}

	u, err := d.St.Q.GetUserByID(r.Context(), uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "account lookup failed")
		return
	}
	if !d.withinQuota(u, file.SizeBytes) {
		writeErr(w, http.StatusRequestEntityTooLarge, "quota_exceeded", "not enough storage to save this")
		return
	}

	_ = d.St.Q.IncrementBlobRefcount(r.Context(), *file.BlobSha256)
	saved, err := d.commitFile(r, uid, nil, file.Name, *file.BlobSha256, file.SizeBytes, file.Kind, false)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not save file")
		return
	}
	_ = d.St.Q.IncrementShareSave(r.Context(), token)
	_ = d.St.Q.IncrementShareDownload(r.Context(), token)
	// Tell the owner their share converted — the growth-loop feedback signal.
	if sv.OwnerID != uid {
		d.notify(r.Context(), sv.OwnerID, "share", "Someone saved your file",
			"\""+file.Name+"\" was saved from a link you shared.", "/shared")
	}
	writeJSON(w, http.StatusCreated, map[string]any{"saved": true, "file": fileJSON(saved)})
}
