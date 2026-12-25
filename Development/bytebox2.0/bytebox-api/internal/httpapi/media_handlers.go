package httpapi

import (
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// How long a presigned direct-download URL stays valid. Long enough for a big
// download or a full video-playback session over a slow link.
const downloadPresignTTL = 6 * time.Hour

// tryResolve implements the opt-in `?resolve=1` protocol: instead of proxying the
// bytes, hand the client a short-lived presigned R2 URL it can fetch directly
// (bypassing this box). Returns true if it wrote a response. Clients that don't
// send resolve=1 (browsers, older app builds) keep getting proxied bytes, so this
// is fully backward-compatible and never breaks an existing download.
//
// The app fetches the returned URL with a clean HTTP client (no bearer), which
// matters because S3/R2 reject a presigned GET that also carries an Authorization
// header — so we deliberately do NOT 302-redirect (that would forward the token).
func (d *Deps) tryResolve(w http.ResponseWriter, r *http.Request, key, mime, filename string, inline bool) bool {
	if r.URL.Query().Get("resolve") != "1" {
		return false
	}
	if d.PresignDownloads {
		if u, ok, err := d.Blobs.PresignGet(r.Context(), key, downloadPresignTTL, mime, filename, inline); err == nil && ok {
			writeJSON(w, http.StatusOK, map[string]any{"url": u, "direct": true})
			return true
		}
	}
	// Can't presign (local disk / disabled) — tell the client to fetch normally.
	writeJSON(w, http.StatusOK, map[string]any{"direct": false})
	return true
}

// serveObject streams a raw object-storage key with HTTP range support.
func (d *Deps) serveObject(w http.ResponseWriter, r *http.Request, key, mime, filename string, inline bool) {
	rsc, _, err := d.Blobs.Open(r.Context(), key)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "unavailable")
		return
	}
	defer rsc.Close()
	w.Header().Set("Content-Type", mime)
	w.Header().Set("Accept-Ranges", "bytes")
	disp := "attachment"
	if inline {
		disp = "inline"
	}
	w.Header().Set("Content-Disposition", disp+"; filename=\""+sanitizeFilename(filename)+"\"")
	w.Header().Set("Cache-Control", "public, max-age=86400")
	http.ServeContent(w, r, filename, time.Time{}, rsc)
}

// handleFileStream serves the transcoded playback copy when ready, falling back
// to the original bytes otherwise.
func (d *Deps) handleFileStream(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	f, err := d.St.Q.GetVaultFile(r.Context(), db.GetVaultFileParams{ID: id, OwnerID: uid})
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "file not found")
		return
	}
	d.trackDownload(r, uid, f, "stream")
	if f.StreamKey != nil {
		if d.tryResolve(w, r, *f.StreamKey, "video/mp4", f.Name, true) {
			return
		}
		d.serveObject(w, r, *f.StreamKey, "video/mp4", f.Name, true)
		return
	}
	if f.BlobSha256 == nil {
		writeErr(w, http.StatusNotFound, "not_found", "unavailable")
		return
	}
	blob, err := d.St.Q.GetBlob(r.Context(), *f.BlobSha256)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "unavailable")
		return
	}
	if d.tryResolve(w, r, blob.ObjectKey, blob.Mime, f.Name, true) {
		return
	}
	d.serveObject(w, r, blob.ObjectKey, blob.Mime, f.Name, true)
}

func (d *Deps) handleFilePoster(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	f, err := d.St.Q.GetVaultFile(r.Context(), db.GetVaultFileParams{ID: id, OwnerID: uid})
	if err != nil || f.PosterKey == nil {
		writeErr(w, http.StatusNotFound, "not_found", "no poster")
		return
	}
	if d.tryResolve(w, r, *f.PosterKey, "image/jpeg", "poster.jpg", true) {
		return
	}
	d.serveObject(w, r, *f.PosterKey, "image/jpeg", "poster.jpg", true)
}

// shareFile resolves + validates a public share token and returns its file.
func (d *Deps) shareFile(w http.ResponseWriter, r *http.Request) (db.File, bool) {
	token := chi.URLParam(r, "token")
	sv, err := d.St.Q.GetShareView(r.Context(), token)
	if err != nil || sv.RevokedAt != nil || (sv.ExpiresAt != nil && time.Now().After(*sv.ExpiresAt)) {
		writeErr(w, http.StatusNotFound, "not_found", "unavailable")
		return db.File{}, false
	}
	f, err := d.St.Q.GetFileByID(r.Context(), sv.FileID)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "unavailable")
		return db.File{}, false
	}
	return f, true
}

func (d *Deps) handleShareTeaser(w http.ResponseWriter, r *http.Request) {
	f, ok := d.shareFile(w, r)
	if !ok {
		return
	}
	if f.TeaserKey == nil {
		writeErr(w, http.StatusNotFound, "not_found", "no teaser")
		return
	}
	d.serveObject(w, r, *f.TeaserKey, "video/mp4", "teaser.mp4", true)
}

func (d *Deps) handleSharePoster(w http.ResponseWriter, r *http.Request) {
	f, ok := d.shareFile(w, r)
	if !ok {
		return
	}
	if f.PosterKey == nil {
		writeErr(w, http.StatusNotFound, "not_found", "no poster")
		return
	}
	d.serveObject(w, r, *f.PosterKey, "image/jpeg", "poster.jpg", true)
}
