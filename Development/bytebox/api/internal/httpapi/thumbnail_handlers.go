package httpapi

import (
	"bytes"
	"context"
	"errors"
	"net/http"

	"github.com/netsphereofficial-jpg/bytebox-api/internal/imaging"
	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// Thumbnails.
//
// Video already had one: the ffmpeg worker cuts a poster at upload time and
// stores its key on the file row. Images had nothing, so any client wanting a
// small preview had to fetch the ORIGINAL. Drawing a 34 px row icon by
// downloading a 4 MB photo is indefensible, and a folder of two hundred photos
// made it tens of megabytes.
//
// GET /v1/files/{id}/thumb is one endpoint for "give me a small representative
// image of this file", whatever its type:
//
//   - a file that already has a poster (any video, or an image thumbnailed
//     earlier) serves it immediately
//   - an image without one is thumbnailed on first request, cached to object
//     storage under the same media/<id>/poster.jpg convention the video worker
//     uses, and recorded in poster_key so it is never generated twice
//   - anything else is a 404, and the client falls back to its type icon
//
// Generating on demand rather than at upload time is deliberate: it fixes every
// image already in the system, not just new ones, and it costs nothing for files
// nobody ever looks at.

// thumbMaxDim is the longest edge of a generated thumbnail. Large enough for a
// grid tile on a high-density display, small enough that the file stays a few
// tens of kilobytes.
const thumbMaxDim = 512

const thumbQuality = 82

// thumbSkipBytes is the size below which generating a thumbnail is not worth it.
//
// Measured on real files: a ~450 KB photo shrinks to 20-57 KB, which is the
// whole point. But a 7 KB PNG came back as a 10.8 KB JPEG — bigger than the file
// it was meant to save, because line art and screenshots compress far better as
// PNG than as JPEG, and the "never upscale" rule leaves the dimensions alone.
// Below this threshold the original IS the thumbnail, so serve it and spend
// neither the CPU nor the storage.
const thumbSkipBytes = 48 << 10

func (d *Deps) handleFileThumb(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	id, ok := urlID(w, r)
	if !ok {
		return
	}

	// Vault-aware, matching /poster: a backed-up file deleted from Files still
	// has a thumbnail worth showing in the restore picker.
	f, err := d.St.Q.GetVaultFile(r.Context(), db.GetVaultFileParams{ID: id, OwnerID: uid})
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "file not found")
		return
	}

	// Already have one (video poster, or an image thumbnailed on an earlier
	// request). This is the overwhelmingly common path.
	if f.PosterKey != nil {
		d.serveThumbKey(w, r, *f.PosterKey)
		return
	}

	if f.Kind != "image" {
		writeErr(w, http.StatusNotFound, "no_thumbnail", "this file has no thumbnail")
		return
	}
	if f.BlobSha256 == nil {
		writeErr(w, http.StatusNotFound, "not_found", "content unavailable")
		return
	}

	// Already small enough to be its own thumbnail.
	if f.SizeBytes <= thumbSkipBytes {
		blob, berr := d.St.Q.GetBlob(r.Context(), *f.BlobSha256)
		if berr != nil {
			writeErr(w, http.StatusNotFound, "not_found", "content unavailable")
			return
		}
		if d.tryResolve(w, r, blob.ObjectKey, blob.Mime, f.Name, true) {
			return
		}
		d.serveObject(w, r, blob.ObjectKey, blob.Mime, f.Name, true)
		return
	}

	key, err := d.generateImageThumb(r.Context(), f)
	if err != nil {
		if errors.Is(err, imaging.ErrTooLarge) {
			// Not a failure: the client shows its type icon instead.
			writeErr(w, http.StatusNotFound, "no_thumbnail", "this image is too large to preview")
			return
		}
		d.Log.Warn("thumbnail generation failed", "file", f.ID, "err", err)
		writeErr(w, http.StatusNotFound, "no_thumbnail", "could not build a thumbnail for this file")
		return
	}

	d.serveThumbKey(w, r, key)
}

// serveThumbKey hands back the cached object, honouring the same ?resolve=1
// protocol as every other media route so the bytes can come straight from R2.
func (d *Deps) serveThumbKey(w http.ResponseWriter, r *http.Request, key string) {
	if d.tryResolve(w, r, key, "image/jpeg", "thumb.jpg", true) {
		return
	}
	d.serveObject(w, r, key, "image/jpeg", "thumb.jpg", true)
}

// generateImageThumb reads the original, scales it, stores the result and
// records the key. Returns the object key of the thumbnail.
//
// Two requests racing on the same cold file will both generate. That is
// harmless: the object key is deterministic, so the second write simply
// overwrites identical bytes and the second poster_key update is a no-op. A lock
// would cost a round-trip on every request to save duplicated work on a
// vanishingly rare one.
func (d *Deps) generateImageThumb(ctx context.Context, f db.File) (string, error) {
	blob, err := d.St.Q.GetBlob(ctx, *f.BlobSha256)
	if err != nil {
		return "", err
	}

	src, _, err := d.Blobs.Open(ctx, blob.ObjectKey)
	if err != nil {
		return "", err
	}
	defer src.Close()

	jpg, err := imaging.Thumbnail(src, thumbMaxDim, thumbQuality)
	if err != nil {
		return "", err
	}

	key := "media/" + f.ID.String() + "/poster.jpg"
	if _, err := d.Blobs.Put(ctx, key, bytes.NewReader(jpg), int64(len(jpg))); err != nil {
		return "", err
	}

	// Record it so every later request (and every other client, including the
	// app) takes the cached path. A failure here only costs a regeneration.
	if err := d.St.Q.SetFilePoster(ctx, db.SetFilePosterParams{
		ID: f.ID, PosterKey: &key, OwnerID: f.OwnerID,
	}); err != nil {
		d.Log.Warn("could not record thumbnail key", "file", f.ID, "err", err)
	}
	return key, nil
}
