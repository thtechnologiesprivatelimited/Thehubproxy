package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/google/uuid"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/video"
)

// uniqueFileName returns [name] if no live file already uses it in [folder], or
// the first free "name (n)" variant otherwise (OS/Drive-style de-duplication),
// keeping every file name unique within its folder for the same owner.
func (d *Deps) uniqueFileName(ctx context.Context, owner uuid.UUID, folder *uuid.UUID, name string) string {
	taken := func(n string) bool {
		exists, _ := d.St.Q.FileNameExists(ctx, db.FileNameExistsParams{OwnerID: owner, FolderID: folder, Name: n, ExcludeID: uuid.Nil})
		return exists
	}
	if !taken(name) {
		return name
	}
	ext := filepath.Ext(name)
	base := strings.TrimSuffix(name, ext)
	for i := 1; i < 1000; i++ {
		cand := fmt.Sprintf("%s (%d)%s", base, i, ext)
		if !taken(cand) {
			return cand
		}
	}
	return name // give up after 999 — extremely unlikely
}

// How long a presigned direct-upload PUT URL stays valid — generous so a big file
// over a slow mobile link doesn't expire mid-transfer.
const uploadPresignTTL = 2 * time.Hour

// isHexSHA256 validates a lowercase 64-char hex digest.
func isHexSHA256(s string) bool {
	if len(s) != 64 {
		return false
	}
	for _, c := range s {
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

// detectKind maps a filename to the files.kind enum from its extension.
func detectKind(name string) string {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v", ".3gp":
		return "video"
	case ".jpg", ".jpeg", ".png", ".gif", ".heic", ".heif", ".webp", ".bmp", ".tiff":
		return "image"
	case ".mp3", ".m4a", ".wav", ".aac", ".flac", ".ogg":
		return "audio"
	case ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".txt", ".md", ".csv":
		return "doc"
	case ".zip", ".rar", ".7z", ".tar", ".gz":
		return "archive"
	case ".apk", ".exe", ".ipa", ".dmg", ".msi", ".deb", ".appimage":
		return "app"
	default:
		return "other"
	}
}

func mimeOf(name string) string {
	if m := mime.TypeByExtension(filepath.Ext(name)); m != "" {
		return m
	}
	return "application/octet-stream"
}

// withinQuota reports whether owner can store `size` more logical bytes.
func (d *Deps) withinQuota(u db.User, size int64) bool {
	if u.QuotaBytes < 0 {
		return true // unlimited (premium)
	}
	return u.UsedBytes+size <= u.QuotaBytes
}

func parseFolder(s string) *uuid.UUID {
	if s == "" {
		return nil
	}
	id, err := uuid.Parse(s)
	if err != nil {
		return nil
	}
	return &id
}

// commitFile is the shared tail of upload + instant-upload: ensure the blob is
// reference-counted, create the logical file row, and charge logical bytes.
func (d *Deps) commitFile(r *http.Request, owner uuid.UUID, folder *uuid.UUID, name, sha string, size int64, kind string, backedUp bool) (db.File, error) {
	// Videos enter "processing" and the transcode worker flips them to "ready"
	// once the poster/teaser/stream are produced.
	status := "ready"
	if kind == "video" {
		status = "processing"
	}
	// Keep names unique within the folder — auto-suffix "name (1)" on collision
	// (matches folder-name uniqueness; covers every upload/copy/share-save path).
	name = d.uniqueFileName(r.Context(), owner, folder, name)
	f, err := d.St.Q.CreateFile(r.Context(), db.CreateFileParams{
		OwnerID:    owner,
		FolderID:   folder,
		Name:       name,
		BlobSha256: &sha,
		SizeBytes:  size,
		Kind:       kind,
		Status:     status,
	})
	if err != nil {
		return db.File{}, err
	}
	_ = d.St.Q.AddUsedBytes(r.Context(), db.AddUsedBytesParams{ID: owner, UsedBytes: size})
	// Backup uploads join the permanent vault.
	if backedUp {
		if bf, berr := d.St.Q.SetFileBackedUp(r.Context(), f.ID); berr == nil {
			f = bf
		}
	}
	if kind == "video" && d.Tasks != nil {
		if task, terr := video.NewTranscodeTask(f.ID); terr == nil {
			_, _ = d.Tasks.Enqueue(task)
		}
	}
	return f, nil
}

// handleUploadProbe is the hash-first "instant upload": if a blob with the given
// sha256 already exists (uploaded by anyone), skip the transfer entirely — bump
// its refcount and create a file row pointing at it. This is what makes popular
// files feel instant and is the core of the dedup cost model.
func (d *Deps) handleUploadProbe(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	var body struct {
		Sha256   string `json:"sha256"`
		Size     int64  `json:"size_bytes"`
		Name     string `json:"name"`
		FolderID string `json:"folder_id"`
		Backup   bool   `json:"backup"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if body.Sha256 == "" || body.Name == "" {
		writeErr(w, http.StatusBadRequest, "invalid_input", "sha256 and name are required")
		return
	}
	if _, err := d.St.Q.GetBlob(r.Context(), body.Sha256); err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"exists": false, "upload_required": true})
		return
	}
	u, err := d.St.Q.GetUserByID(r.Context(), uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "account lookup failed")
		return
	}
	// Idempotent re-link: if this user already has a live file for the blob,
	// return it instead of creating a duplicate. This is what makes a reinstall
	// or device switch re-link the library rather than clone every photo (the
	// device-local backup ledger is empty on a fresh install, so the client
	// re-probes everything).
	if existing, err := d.St.Q.GetUserFileByBlob(r.Context(), db.GetUserFileByBlobParams{
		OwnerID: uid, BlobSha256: &body.Sha256,
	}); err == nil {
		// A backup of content the user already owns joins the vault (no re-upload).
		if body.Backup && existing.BackedUpAt == nil {
			if bf, berr := d.St.Q.SetFileBackedUp(r.Context(), existing.ID); berr == nil {
				existing = bf
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{"exists": true, "instant": true, "file": fileJSON(existing)})
		return
	}
	if !d.withinQuota(u, body.Size) {
		writeErr(w, http.StatusRequestEntityTooLarge, "quota_exceeded", "not enough storage")
		return
	}
	_ = d.St.Q.IncrementBlobRefcount(r.Context(), body.Sha256)
	f, err := d.commitFile(r, uid, parseFolder(body.FolderID), body.Name, body.Sha256, body.Size, detectKind(body.Name), body.Backup)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not create file")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"exists": true, "instant": true, "file": fileJSON(f)})
}

// handleCheckBatch powers incremental backup: the client sends a batch of content
// hashes and gets back the subset it can skip because the user already has them as
// live files. One round-trip replaces N per-file probes when little/nothing has
// changed since the last backup — the common "keep my library backed up" case.
func (d *Deps) handleCheckBatch(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	var body struct {
		Sha256s []string `json:"sha256s"`
		// When the backup flow sends backup:true, the already-present files it's
		// skipping are still flagged into the vault (they'd never hit presign/commit).
		Backup bool `json:"backup"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	// De-dup + drop blanks; cap the batch so one request can't scan an unbounded set.
	const maxBatch = 5000
	seen := make(map[string]struct{}, len(body.Sha256s))
	hashes := make([]string, 0, len(body.Sha256s))
	for _, h := range body.Sha256s {
		if h == "" {
			continue
		}
		if _, dup := seen[h]; dup {
			continue
		}
		seen[h] = struct{}{}
		hashes = append(hashes, h)
		if len(hashes) >= maxBatch {
			break
		}
	}
	if len(hashes) == 0 {
		writeJSON(w, http.StatusOK, map[string]any{"have": []string{}})
		return
	}
	rows, err := d.St.Q.HasUserFilesByBlobs(r.Context(), db.HasUserFilesByBlobsParams{OwnerID: uid, Hashes: hashes})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not check backup state")
		return
	}
	have := make([]string, 0, len(rows))
	for _, h := range rows {
		if h != nil {
			have = append(have, *h)
		}
	}
	// Add the already-present files to the vault (they're being "backed up" but
	// skipped since the server already holds the bytes). No-op for non-backup calls.
	if body.Backup && len(have) > 0 {
		_ = d.St.Q.MarkBackedUpByBlobs(r.Context(), db.MarkBackedUpByBlobsParams{OwnerID: uid, Hashes: have})
	}
	writeJSON(w, http.StatusOK, map[string]any{"have": have})
}

// handleDirectUpload accepts a multipart file (field "file"), streams it to a
// temp file while computing its SHA-256, then dedups: if the content already
// exists, the upload is discarded and the existing blob is reused; otherwise the
// blob is written to storage. Quota is enforced; logical bytes are charged.
// folder/name come via query params (?folder=&name=). Resumable tus is Phase 2.
// maxUploadBytes caps a single direct upload so a malicious request can't
// exhaust the box's memory/temp disk. (Cloudflare already caps proxied bodies at
// 100 MB; larger files need the resumable tus path — Phase 2.)
const maxUploadBytes = 256 << 20

func (d *Deps) handleDirectUpload(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	folder := parseFolder(r.URL.Query().Get("folder"))
	name := strings.TrimSpace(r.URL.Query().Get("name"))
	r.Body = http.MaxBytesReader(w, r.Body, maxUploadBytes)

	reader, err := r.MultipartReader()
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_upload", "expected multipart/form-data")
		return
	}
	var part *partReader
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
			if name == "" {
				name = p.FileName()
			}
			part = &partReader{p}
			break
		}
		_ = p.Close()
	}
	if part == nil || name == "" {
		writeErr(w, http.StatusBadRequest, "invalid_upload", "missing file part or name")
		return
	}

	// Stream to a temp file, hashing as we go.
	tmp, err := os.CreateTemp("", "bytebox-upload-*")
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "io_error", "could not buffer upload")
		return
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()

	h := sha256.New()
	size, err := io.Copy(io.MultiWriter(tmp, h), part)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "io_error", "upload interrupted")
		return
	}
	sha := hex.EncodeToString(h.Sum(nil))

	// Quota check before we commit anything.
	u, err := d.St.Q.GetUserByID(r.Context(), uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "account lookup failed")
		return
	}
	if !d.withinQuota(u, size) {
		d.notify(r.Context(), uid, "storage", "Storage full",
			"An upload was blocked because your storage is full. Free up space or upgrade.", "/account")
		writeErr(w, http.StatusRequestEntityTooLarge, "quota_exceeded", "not enough storage")
		return
	}

	// Dedup: reuse the blob if the content already exists, else store it.
	deduped := false
	if _, err := d.St.Q.GetBlob(r.Context(), sha); err == nil {
		deduped = true
		_ = d.St.Q.IncrementBlobRefcount(r.Context(), sha)
	} else {
		objectKey := "blobs/" + sha
		if _, err := tmp.Seek(0, io.SeekStart); err != nil {
			writeErr(w, http.StatusInternalServerError, "io_error", "could not finalize upload")
			return
		}
		// Pass the known size so the S3 backend streams instead of buffering the
		// whole object in memory (which OOM-killed the API under load).
		if _, err := d.Blobs.Put(r.Context(), objectKey, tmp, size); err != nil {
			writeErr(w, http.StatusInternalServerError, "storage_error", "could not store file")
			return
		}
		if _, err := d.St.Q.CreateBlob(r.Context(), db.CreateBlobParams{
			Sha256: sha, SizeBytes: size, ObjectKey: objectKey,
			StorageBackend: d.Blobs.Backend(), Mime: mimeOf(name),
		}); err != nil {
			writeErr(w, http.StatusInternalServerError, "db_error", "could not record blob")
			return
		}
	}

	f, err := d.commitFile(r, uid, folder, name, sha, size, detectKind(name), false)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not create file")
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"file": fileJSON(f), "deduped": deduped})
}

// linkExistingBlob re-links content the server already has (caller confirmed
// GetBlob succeeded): returns the user's existing file for the blob, or creates a
// new file row pointing at the shared blob (refcount bumped, quota charged).
// ok=false means an error response was already written to w.
func (d *Deps) linkExistingBlob(w http.ResponseWriter, r *http.Request, uid uuid.UUID, sha string, size int64, name, folderID string, backedUp bool) (db.File, bool) {
	if existing, err := d.St.Q.GetUserFileByBlob(r.Context(), db.GetUserFileByBlobParams{OwnerID: uid, BlobSha256: &sha}); err == nil {
		// Idempotent: user already has this file. If this is a backup and the file
		// isn't in the vault yet, add it (no re-upload — same content).
		if backedUp && existing.BackedUpAt == nil {
			if bf, berr := d.St.Q.SetFileBackedUp(r.Context(), existing.ID); berr == nil {
				existing = bf
			}
		}
		return existing, true
	}
	u, err := d.St.Q.GetUserByID(r.Context(), uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "account lookup failed")
		return db.File{}, false
	}
	if !d.withinQuota(u, size) {
		writeErr(w, http.StatusRequestEntityTooLarge, "quota_exceeded", "not enough storage")
		return db.File{}, false
	}
	_ = d.St.Q.IncrementBlobRefcount(r.Context(), sha)
	f, err := d.commitFile(r, uid, parseFolder(folderID), name, sha, size, detectKind(name), backedUp)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not create file")
		return db.File{}, false
	}
	return f, true
}

// handleUploadPresign begins a direct-to-R2 upload. The client sends the content
// hash up front; if the blob already exists we instant-link it (no transfer),
// otherwise we quota-gate and return a short-lived presigned PUT URL the client
// uploads to directly — bytes never touch this box. handleUploadCommit finalises.
func (d *Deps) handleUploadPresign(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	var body struct {
		Sha256   string `json:"sha256"`
		Size     int64  `json:"size_bytes"`
		Name     string `json:"name"`
		FolderID string `json:"folder_id"`
		Backup   bool   `json:"backup"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	body.Sha256 = strings.ToLower(strings.TrimSpace(body.Sha256))
	body.Name = strings.TrimSpace(body.Name)
	if !isHexSHA256(body.Sha256) || body.Name == "" {
		writeErr(w, http.StatusBadRequest, "invalid_input", "valid sha256 and name are required")
		return
	}
	// Already have this content? Instant-link with no transfer (dedup).
	if _, err := d.St.Q.GetBlob(r.Context(), body.Sha256); err == nil {
		f, ok := d.linkExistingBlob(w, r, uid, body.Sha256, body.Size, body.Name, body.FolderID, body.Backup)
		if !ok {
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"exists": true, "instant": true, "file": fileJSON(f)})
		return
	}
	// New content — quota-gate, then hand back a direct PUT URL.
	u, err := d.St.Q.GetUserByID(r.Context(), uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "account lookup failed")
		return
	}
	if !d.withinQuota(u, body.Size) {
		writeErr(w, http.StatusRequestEntityTooLarge, "quota_exceeded", "not enough storage")
		return
	}
	key := "blobs/" + body.Sha256
	putURL, ok, err := d.Blobs.PresignPut(r.Context(), key, uploadPresignTTL)
	if err != nil || !ok {
		// Local/dev backend can't presign — tell the client to use /uploads/direct.
		writeJSON(w, http.StatusOK, map[string]any{"upload_required": true, "use_direct": true})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"upload_required": true, "put_url": putURL, "key": key})
}

// handleUploadCommit finalises a presigned direct upload: confirm the object
// landed, verify its hash server-side (streaming it back from R2) so a client
// can't poison the content-addressed store, then record the blob + file. The blob
// row — which is what dedup keys off — is created only AFTER verification, so an
// unverified object is invisible to other users.
func (d *Deps) handleUploadCommit(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	var body struct {
		Sha256   string `json:"sha256"`
		Size     int64  `json:"size_bytes"`
		Name     string `json:"name"`
		FolderID string `json:"folder_id"`
		Backup   bool   `json:"backup"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	body.Sha256 = strings.ToLower(strings.TrimSpace(body.Sha256))
	body.Name = strings.TrimSpace(body.Name)
	if !isHexSHA256(body.Sha256) || body.Name == "" {
		writeErr(w, http.StatusBadRequest, "invalid_input", "valid sha256 and name are required")
		return
	}
	key := "blobs/" + body.Sha256

	// A concurrent uploader may already have registered this blob → just link it.
	if _, err := d.St.Q.GetBlob(r.Context(), body.Sha256); err == nil {
		f, ok := d.linkExistingBlob(w, r, uid, body.Sha256, body.Size, body.Name, body.FolderID, body.Backup)
		if !ok {
			return
		}
		writeJSON(w, http.StatusCreated, map[string]any{"file": fileJSON(f), "deduped": true})
		return
	}

	// Confirm the client's direct upload actually landed at the declared size.
	size, exists, err := d.Blobs.Stat(r.Context(), key)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "storage_error", "could not check upload")
		return
	}
	if !exists {
		writeErr(w, http.StatusBadRequest, "upload_missing", "no uploaded object found — PUT it first")
		return
	}
	if body.Size > 0 && size != body.Size {
		_ = d.Blobs.Delete(r.Context(), key)
		writeErr(w, http.StatusBadRequest, "size_mismatch", "uploaded size does not match")
		return
	}

	u, err := d.St.Q.GetUserByID(r.Context(), uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "account lookup failed")
		return
	}
	if !d.withinQuota(u, size) {
		writeErr(w, http.StatusRequestEntityTooLarge, "quota_exceeded", "not enough storage")
		return
	}

	// Verify the content hash server-side by streaming the object back from R2.
	// This binds the bytes to the blobs/<sha> key so a client can't upload content
	// X under someone else's hash. Only reached for genuinely-new content.
	rsc, _, err := d.Blobs.Open(r.Context(), key)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "storage_error", "could not read upload")
		return
	}
	h := sha256.New()
	_, cerr := io.Copy(h, rsc)
	_ = rsc.Close()
	if cerr != nil {
		writeErr(w, http.StatusInternalServerError, "io_error", "could not verify upload")
		return
	}
	if hex.EncodeToString(h.Sum(nil)) != body.Sha256 {
		_ = d.Blobs.Delete(r.Context(), key)
		writeErr(w, http.StatusBadRequest, "hash_mismatch", "uploaded content does not match its hash")
		return
	}

	// Record the blob (now dedup-visible). A concurrent commit may have won the
	// race — if CreateBlob fails but the blob now exists, link it instead.
	if _, err := d.St.Q.CreateBlob(r.Context(), db.CreateBlobParams{
		Sha256: body.Sha256, SizeBytes: size, ObjectKey: key,
		StorageBackend: d.Blobs.Backend(), Mime: mimeOf(body.Name),
	}); err != nil {
		if _, gerr := d.St.Q.GetBlob(r.Context(), body.Sha256); gerr == nil {
			f, ok := d.linkExistingBlob(w, r, uid, body.Sha256, size, body.Name, body.FolderID, body.Backup)
			if !ok {
				return
			}
			writeJSON(w, http.StatusCreated, map[string]any{"file": fileJSON(f), "deduped": true})
			return
		}
		writeErr(w, http.StatusInternalServerError, "db_error", "could not record blob")
		return
	}
	f, err := d.commitFile(r, uid, parseFolder(body.FolderID), body.Name, body.Sha256, size, detectKind(body.Name), body.Backup)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not create file")
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"file": fileJSON(f), "deduped": false})
}

// handleFileContent streams a file's bytes with HTTP range support (seek/resume
// for downloads and in-app video playback). Uses the vault-aware lookup so a
// backed-up file deleted from Files can still be restored/downloaded.
func (d *Deps) handleFileContent(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	f, err := d.St.Q.GetVaultFile(r.Context(), db.GetVaultFileParams{ID: id, OwnerID: uid})
	if err != nil || f.BlobSha256 == nil {
		writeErr(w, http.StatusNotFound, "not_found", "file not found")
		return
	}
	d.trackDownload(r, uid, f, "content")
	blob, err := d.St.Q.GetBlob(r.Context(), *f.BlobSha256)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "blob missing")
		return
	}
	// Media plays inline; everything else downloads as an attachment.
	inline := f.Kind == "video" || f.Kind == "image" || f.Kind == "audio"
	// New clients opt into a direct-from-R2 URL via ?resolve=1 (bytes bypass the
	// box); everyone else gets proxied bytes exactly as before.
	if d.tryResolve(w, r, blob.ObjectKey, blob.Mime, f.Name, inline) {
		return
	}
	rsc, _, err := d.Blobs.Open(r.Context(), blob.ObjectKey)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "content unavailable")
		return
	}
	defer rsc.Close()
	w.Header().Set("Content-Type", blob.Mime)
	w.Header().Set("Accept-Ranges", "bytes")
	disp := "attachment"
	if inline {
		disp = "inline"
	}
	w.Header().Set("Content-Disposition", disp+"; filename=\""+sanitizeFilename(f.Name)+"\"")
	http.ServeContent(w, r, f.Name, f.UpdatedAt, rsc)
}

// partReader adapts a multipart.Part to io.Reader (named type keeps the upload
// handler readable and lets us attach behavior later if needed).
type partReader struct{ r io.Reader }

func (p *partReader) Read(b []byte) (int, error) { return p.r.Read(b) }
