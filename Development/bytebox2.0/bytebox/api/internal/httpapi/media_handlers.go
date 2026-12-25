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
	// A video that carries the looping animated preview (media/<id>/preview.webp,
	// produced by the transcode worker) serves THAT as its poster: any surface
	// that just renders an <img>/Image widget then shows a moving preview instead
	// of a frozen frame — the share page and the app's share screen included, with
	// no client release. Falls through to the still frame when it isn't there.
	//
	// ?still=1 opts out. FCM fetches notification images server-side and Android
	// will not render an animated WebP as a big picture, so the push fan-out asks
	// for the frozen JPEG frame instead of the loop.
	if f.Kind == "video" && r.URL.Query().Get("still") != "1" {
		previewKey := "media/" + f.ID.String() + "/preview.webp"
		if _, exists, _ := d.Blobs.Stat(r.Context(), previewKey); exists {
			d.serveObject(w, r, previewKey, "image/webp", "preview.webp", true)
			return
		}
	}
	if f.PosterKey == nil {
		writeErr(w, http.StatusNotFound, "not_found", "no poster")
		return
	}
	d.serveObject(w, r, *f.PosterKey, "image/jpeg", "poster.jpg", true)
}

// handleShareStream serves the FULL video for a valid share token (public, no
// auth) with HTTP range support — the "open the link, watch the whole video"
// path that mirrors a normal shared upload. Scoped and gated deliberately:
//   - only video/audio shares stream in full (a 'view' share of a private
//     doc/pdf/archive is NOT publicly downloadable here — that stays app-only);
//   - password-protected shares are refused (the password gate, still enforced
//     by Save-to-app, must not be bypassable by a bare GET);
//   - when the backend can presign, playback 302-redirects to R2 so the bulk of
//     public video egress bypasses this box.
func (d *Deps) handleShareStream(w http.ResponseWriter, r *http.Request) {
	token := chi.URLParam(r, "token")
	sv, err := d.St.Q.GetShareView(r.Context(), token)
	if err != nil || sv.RevokedAt != nil || (sv.ExpiresAt != nil && time.Now().After(*sv.ExpiresAt)) {
		writeErr(w, http.StatusNotFound, "not_found", "unavailable")
		return
	}
	if sv.PasswordHash != nil {
		writeErr(w, http.StatusForbidden, "password_required", "this link is password-protected; open it in the app")
		return
	}
	if sv.FileKind != "video" && sv.FileKind != "audio" {
		writeErr(w, http.StatusNotFound, "not_found", "unavailable")
		return
	}
	f, err := d.St.Q.GetFileByID(r.Context(), sv.FileID)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "unavailable")
		return
	}
	if f.StreamKey != nil {
		d.serveShareBytes(w, r, *f.StreamKey, "video/mp4", f.Name)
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
	d.serveShareBytes(w, r, blob.ObjectKey, blob.Mime, f.Name)
}

// serveShareBytes streams a public share object. Because the endpoint is
// unauthenticated (no bearer to leak), it can safely 302-redirect straight to a
// presigned R2 URL so the bytes bypass this box — the egress win the authed
// paths get via ?resolve=1. Falls back to proxying when presign is unavailable
// (local disk). Marked private/no-store so a revoked link isn't served from a
// shared cache after revocation.
func (d *Deps) serveShareBytes(w http.ResponseWriter, r *http.Request, key, mime, filename string) {
	if d.PresignDownloads {
		if u, ok, err := d.Blobs.PresignGet(r.Context(), key, downloadPresignTTL, mime, filename, true); err == nil && ok {
			w.Header().Set("Cache-Control", "private, no-store")
			http.Redirect(w, r, u, http.StatusFound)
			return
		}
	}
	w.Header().Set("Cache-Control", "private, no-store")
	d.serveObject(w, r, key, mime, filename, true)
}
