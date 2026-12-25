package httpapi

import (
	"bytes"
	"io"
	"net/http"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// maxSubtitleBytes caps an uploaded caption track. Subtitles are small text
// files; 2 MiB is generous even for a feature-length .srt.
const maxSubtitleBytes = 2 << 20

// handleUploadSubtitle stores a user-uploaded .srt/.vtt caption track for a
// video (PUT /v1/files/{id}/subtitle, raw text body).
func (d *Deps) handleUploadSubtitle(w http.ResponseWriter, r *http.Request) {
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
	body, err := io.ReadAll(io.LimitReader(r.Body, maxSubtitleBytes+1))
	if err != nil || len(body) == 0 {
		writeErr(w, http.StatusBadRequest, "empty_subtitle", "subtitle is empty")
		return
	}
	if len(body) > maxSubtitleBytes {
		writeErr(w, http.StatusRequestEntityTooLarge, "too_large", "subtitle file too large")
		return
	}
	key := "subtitles/" + f.ID.String() + ".sub"
	if _, err := d.Blobs.Put(r.Context(), key, bytes.NewReader(body), int64(len(body))); err != nil {
		writeErr(w, http.StatusInternalServerError, "store_error", "could not store subtitle")
		return
	}
	if err := d.St.Q.SetSubtitleKey(r.Context(), db.SetSubtitleKeyParams{ID: f.ID, SubtitleKey: &key, OwnerID: uid}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not save subtitle")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "has_subtitle": true})
}

// handleGetSubtitle serves the stored caption track (GET /v1/files/{id}/subtitle).
func (d *Deps) handleGetSubtitle(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	f, err := d.St.Q.GetFile(r.Context(), db.GetFileParams{ID: id, OwnerID: uid})
	if err != nil || f.SubtitleKey == nil {
		writeErr(w, http.StatusNotFound, "not_found", "no subtitle")
		return
	}
	d.serveObject(w, r, *f.SubtitleKey, "text/plain; charset=utf-8", f.Name+".sub", true)
}

// handleDeleteSubtitle removes the caption track (DELETE /v1/files/{id}/subtitle).
func (d *Deps) handleDeleteSubtitle(w http.ResponseWriter, r *http.Request) {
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
	if f.SubtitleKey != nil {
		_ = d.Blobs.Delete(r.Context(), *f.SubtitleKey)
	}
	if err := d.St.Q.SetSubtitleKey(r.Context(), db.SetSubtitleKeyParams{ID: f.ID, SubtitleKey: nil, OwnerID: uid}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not remove subtitle")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
