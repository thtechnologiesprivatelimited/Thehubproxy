package httpapi

import (
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"os"
	"time"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// storeUploadedImage reads a single multipart "file" part (an image), stores it
// in the deduped blob store, and returns its sha256. On any failure it writes
// the error response and returns ("", false). Shared by avatar/photo/banner
// uploads so the multipart + blob handling lives in one place.
func (d *Deps) storeUploadedImage(w http.ResponseWriter, r *http.Request, maxBytes int64) (string, bool) {
	r.Body = http.MaxBytesReader(w, r.Body, maxBytes)
	reader, err := r.MultipartReader()
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_upload", "expected multipart/form-data")
		return "", false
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
			return "", false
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
		return "", false
	}
	if detectKind(filename) != "image" {
		writeErr(w, http.StatusBadRequest, "invalid_image", "must be an image")
		return "", false
	}

	tmp, err := os.CreateTemp("", "bytebox-img-*")
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "io_error", "could not buffer upload")
		return "", false
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()

	h := sha256.New()
	size, err := io.Copy(io.MultiWriter(tmp, h), part)
	if err != nil || size == 0 {
		writeErr(w, http.StatusBadRequest, "io_error", "upload interrupted or empty")
		return "", false
	}
	sha := hex.EncodeToString(h.Sum(nil))

	if _, err := d.St.Q.GetBlob(r.Context(), sha); err == nil {
		_ = d.St.Q.IncrementBlobRefcount(r.Context(), sha)
	} else {
		objectKey := "blobs/" + sha
		if _, err := tmp.Seek(0, io.SeekStart); err != nil {
			writeErr(w, http.StatusInternalServerError, "io_error", "could not finalize upload")
			return "", false
		}
		if _, err := d.Blobs.Put(r.Context(), objectKey, tmp, size); err != nil {
			writeErr(w, http.StatusInternalServerError, "storage_error", "could not store image")
			return "", false
		}
		if _, err := d.St.Q.CreateBlob(r.Context(), db.CreateBlobParams{
			Sha256: sha, SizeBytes: size, ObjectKey: objectKey,
			StorageBackend: d.Blobs.Backend(), Mime: mimeOf(filename),
		}); err != nil {
			writeErr(w, http.StatusInternalServerError, "db_error", "could not record image")
			return "", false
		}
	}
	return sha, true
}

// serveBlobImage streams a stored blob (by sha) as an image with a long cache.
func (d *Deps) serveBlobImage(w http.ResponseWriter, r *http.Request, sha *string) {
	if sha == nil {
		writeErr(w, http.StatusNotFound, "not_found", "no image")
		return
	}
	blob, err := d.St.Q.GetBlob(r.Context(), *sha)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "image unavailable")
		return
	}
	rsc, _, err := d.Blobs.Open(r.Context(), blob.ObjectKey)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "image unavailable")
		return
	}
	defer rsc.Close()
	w.Header().Set("Content-Type", blob.Mime)
	w.Header().Set("Cache-Control", "public, max-age=86400")
	http.ServeContent(w, r, "image", time.Time{}, rsc)
}
