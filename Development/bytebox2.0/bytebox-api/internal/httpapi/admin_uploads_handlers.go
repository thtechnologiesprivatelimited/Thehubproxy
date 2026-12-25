package httpapi

import (
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
)

const maxNotifyImageBytes = 5 << 20 // 5 MiB — well under the FCM image ceiling.

// handleAdminUploadImage stores an admin-supplied notification banner and returns
// a public URL FCM can fetch. The image lives under the notify-media/ object-store
// prefix with an unguessable name; it is served (no auth) by handleNotifyMedia so
// FCM's fetchers and the device can load it.
func (d *Deps) handleAdminUploadImage(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxNotifyImageBytes)
	reader, err := r.MultipartReader()
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_upload", "expected multipart/form-data")
		return
	}
	var part *partReader
	filename := "image"
	for {
		p, err := reader.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			writeErr(w, http.StatusBadRequest, "invalid_upload", "malformed multipart body")
			return
		}
		if p.FormName() == "file" {
			if p.FileName() != "" {
				filename = p.FileName()
			}
			part = &partReader{p}
			break
		}
		_ = p.Close()
	}
	if part == nil {
		writeErr(w, http.StatusBadRequest, "invalid_upload", "missing file part")
		return
	}
	if detectKind(filename) != "image" {
		writeErr(w, http.StatusBadRequest, "invalid_image", "file must be an image")
		return
	}

	tmp, err := os.CreateTemp("", "bytebox-notify-img-*")
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "io_error", "could not buffer upload")
		return
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()

	size, err := io.Copy(tmp, part)
	if err != nil || size == 0 {
		writeErr(w, http.StatusBadRequest, "io_error", "upload interrupted or empty")
		return
	}

	ext := strings.ToLower(filepath.Ext(filename))
	if ext == "" {
		ext = ".png"
	}
	name := randomToken(16) + ext
	if _, err := tmp.Seek(0, io.SeekStart); err != nil {
		writeErr(w, http.StatusInternalServerError, "io_error", "could not finalize upload")
		return
	}
	if _, err := d.Blobs.Put(r.Context(), "notify-media/"+name, tmp, size); err != nil {
		writeErr(w, http.StatusInternalServerError, "storage_error", "could not store image")
		return
	}
	url := strings.TrimRight(d.PublicAPIURL, "/") + "/v1/notify-media/" + name
	writeJSON(w, http.StatusOK, map[string]any{"url": url})
}

// handleNotifyMedia publicly serves an admin-uploaded notification image so FCM
// (which fetches the banner server-side) and the device can load it without auth.
// Only the notify-media/ prefix is reachable and {name} can't traverse out of it.
func (d *Deps) handleNotifyMedia(w http.ResponseWriter, r *http.Request) {
	name := chi.URLParam(r, "name")
	if name == "" || strings.ContainsAny(name, "/\\") || strings.Contains(name, "..") {
		writeErr(w, http.StatusNotFound, "not_found", "not found")
		return
	}
	rsc, _, err := d.Blobs.Open(r.Context(), "notify-media/"+name)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "image unavailable")
		return
	}
	defer rsc.Close()
	w.Header().Set("Content-Type", mimeOf(name))
	w.Header().Set("Cache-Control", "public, max-age=86400")
	http.ServeContent(w, r, name, time.Time{}, rsc)
}
