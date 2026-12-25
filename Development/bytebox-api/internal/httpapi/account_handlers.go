package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"os"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/netsphereofficial-jpg/bytebox-api/internal/auth"
	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// handleChangePassword updates the caller's password after verifying the
// current one. Social/OTP-only accounts (no existing password) may set one
// without the current-password check.
func (d *Deps) handleChangePassword(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	var body struct {
		CurrentPassword string `json:"current_password"`
		NewPassword     string `json:"new_password"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if len(body.NewPassword) < 8 {
		writeErr(w, http.StatusBadRequest, "invalid_input", "new password must be at least 8 characters")
		return
	}
	u, err := d.St.Q.GetUserByID(r.Context(), uid)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "account not found")
		return
	}
	if u.PasswordHash != nil && !auth.CheckPassword(*u.PasswordHash, body.CurrentPassword) {
		writeErr(w, http.StatusUnauthorized, "bad_password", "current password is incorrect")
		return
	}
	hash, err := auth.HashPassword(body.NewPassword)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "hash_error", "could not set password")
		return
	}
	if err := d.St.Q.SetUserPassword(r.Context(), db.SetUserPasswordParams{ID: uid, PasswordHash: &hash}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not update password")
		return
	}
	d.notify(r.Context(), uid, "system", "Password changed",
		"Your password was updated. If this wasn't you, revoke your sessions and reset it.", "/account")
	w.WriteHeader(http.StatusNoContent)
}

const maxAvatarBytes = 8 << 20 // 8 MiB

// handleUploadAvatar accepts a multipart image (field "file"), stores it as a
// deduped blob, and points the user's avatar at a public URL serving it. The
// previous avatar blob is released.
func (d *Deps) handleUploadAvatar(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	r.Body = http.MaxBytesReader(w, r.Body, maxAvatarBytes)

	reader, err := r.MultipartReader()
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_upload", "expected multipart/form-data")
		return
	}
	var part *partReader
	filename := "avatar"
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
		writeErr(w, http.StatusBadRequest, "invalid_image", "avatar must be an image")
		return
	}

	tmp, err := os.CreateTemp("", "bytebox-avatar-*")
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "io_error", "could not buffer upload")
		return
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()

	h := sha256.New()
	size, err := io.Copy(io.MultiWriter(tmp, h), part)
	if err != nil || size == 0 {
		writeErr(w, http.StatusBadRequest, "io_error", "upload interrupted or empty")
		return
	}
	sha := hex.EncodeToString(h.Sum(nil))

	// Dedup: reuse an existing blob, else store it. Avatars are not charged
	// against quota — they only hold a blob reference.
	if _, err := d.St.Q.GetBlob(r.Context(), sha); err == nil {
		_ = d.St.Q.IncrementBlobRefcount(r.Context(), sha)
	} else {
		objectKey := "blobs/" + sha
		if _, err := tmp.Seek(0, io.SeekStart); err != nil {
			writeErr(w, http.StatusInternalServerError, "io_error", "could not finalize upload")
			return
		}
		if _, err := d.Blobs.Put(r.Context(), objectKey, tmp, size); err != nil {
			writeErr(w, http.StatusInternalServerError, "storage_error", "could not store avatar")
			return
		}
		if _, err := d.St.Q.CreateBlob(r.Context(), db.CreateBlobParams{
			Sha256: sha, SizeBytes: size, ObjectKey: objectKey,
			StorageBackend: d.Blobs.Backend(), Mime: mimeOf(filename),
		}); err != nil {
			writeErr(w, http.StatusInternalServerError, "db_error", "could not record avatar")
			return
		}
	}

	prev, _ := d.St.Q.GetUserByID(r.Context(), uid)
	avatarURL := strings.TrimRight(d.PublicAPIURL, "/") + "/v1/users/" + uid.String() + "/avatar?v=" + sha[:8]
	if err := d.St.Q.SetUserAvatarBlob(r.Context(), db.SetUserAvatarBlobParams{ID: uid, AvatarBlob: &sha, AvatarUrl: &avatarURL}); err != nil {
		_ = d.St.Q.IncrementBlobRefcount(r.Context(), sha) // undo would be wrong; leave ref, GC sweeps later
		writeErr(w, http.StatusInternalServerError, "db_error", "could not update avatar")
		return
	}
	if prev.AvatarBlob != nil && *prev.AvatarBlob != sha {
		d.releaseBlob(r.Context(), *prev.AvatarBlob)
	}
	fresh, _ := d.St.Q.GetUserByID(r.Context(), uid)
	writeJSON(w, http.StatusOK, userJSON(fresh))
}

// handleRemoveAvatar clears the caller's avatar: it nulls avatar_blob +
// avatar_url and releases the previously-referenced blob (GC'd from storage once
// unreferenced). Idempotent — removing an absent avatar still returns the user.
func (d *Deps) handleRemoveAvatar(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	prev, err := d.St.Q.GetUserByID(r.Context(), uid)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "account not found")
		return
	}
	if err := d.St.Q.SetUserAvatarBlob(r.Context(), db.SetUserAvatarBlobParams{
		ID: uid, AvatarBlob: nil, AvatarUrl: nil,
	}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not clear avatar")
		return
	}
	if prev.AvatarBlob != nil {
		d.releaseBlob(r.Context(), *prev.AvatarBlob)
	}
	fresh, _ := d.St.Q.GetUserByID(r.Context(), uid)
	writeJSON(w, http.StatusOK, userJSON(fresh))
}

// handleDeleteAccount permanently deletes the caller's own account: recycles all
// their files/folders (the janitor reclaims storage + blobs on the next sweep),
// releases the avatar blob, revokes every session, and anonymizes the row so the
// email/phone/username are freed for re-registration. The user row is tombstoned
// (status='deleted') rather than hard-deleted so FKs from any channels/messages
// they created stay valid. Irreversible — the app confirms before calling this.
func (d *Deps) handleDeleteAccount(w http.ResponseWriter, r *http.Request) {
	uid, ok := userID(r)
	if !ok {
		writeErr(w, http.StatusUnauthorized, "unauthorized", "not signed in")
		return
	}
	if err := d.purgeUserAccount(r.Context(), uid); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not delete account")
		return
	}
	d.Log.Info("account deleted", "user", uid)
	w.WriteHeader(http.StatusNoContent)
}

// purgeUserAccount recycles a user's owned content, cuts their sessions, releases
// their avatar blob, and anonymizes+tombstones the row (status='deleted', NULL
// email/phone/username) so the identifiers free up for re-registration. Shared by
// self-delete (DELETE /v1/me) and admin delete. Best-effort per step; the
// anonymize is the point of no return.
func (d *Deps) purgeUserAccount(ctx context.Context, uid uuid.UUID) error {
	u, err := d.St.Q.GetUserByID(ctx, uid)
	if err != nil {
		return err
	}
	// Vault permanence is account-scoped: on account deletion, drop backup
	// protection so the janitor purges every file (else vault blobs would leak).
	_ = d.St.Q.ClearAllUserBackedUp(ctx, uid)
	_ = d.St.Q.SoftDeleteAllUserFiles(ctx, uid)
	_ = d.St.Q.SoftDeleteAllUserFolders(ctx, uid)
	_ = d.St.Q.RevokeAllUserRefreshTokens(ctx, uid)
	if u.AvatarBlob != nil {
		d.releaseBlob(ctx, *u.AvatarBlob)
	}
	return d.St.Q.DeleteAccount(ctx, uid)
}

// handleUserAvatar streams a user's uploaded avatar image. Public on purpose:
// avatars are low-sensitivity and this lets the apps load them with a plain
// <img>/cached_network_image (no auth header on image requests).
func (d *Deps) handleUserAvatar(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "invalid user id")
		return
	}
	u, err := d.St.Q.GetUserByID(r.Context(), id)
	if err != nil || u.AvatarBlob == nil {
		writeErr(w, http.StatusNotFound, "not_found", "no avatar")
		return
	}
	blob, err := d.St.Q.GetBlob(r.Context(), *u.AvatarBlob)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "avatar unavailable")
		return
	}
	rsc, _, err := d.Blobs.Open(r.Context(), blob.ObjectKey)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "avatar unavailable")
		return
	}
	defer rsc.Close()
	w.Header().Set("Content-Type", blob.Mime)
	w.Header().Set("Cache-Control", "public, max-age=86400")
	http.ServeContent(w, r, "avatar", u.UpdatedAt, rsc)
}

// handleListSessions lists the caller's active sign-in sessions (one per live
// refresh token) for the "manage devices" screen.
func (d *Deps) handleListSessions(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	rows, err := d.St.Q.ListUserSessions(r.Context(), uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load sessions")
		return
	}
	out := make([]map[string]any, 0, len(rows))
	for _, s := range rows {
		out = append(out, map[string]any{
			"id":         s.ID,
			"user_agent": s.UserAgent,
			"created_at": s.CreatedAt,
			"expires_at": s.ExpiresAt,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"sessions": out})
}

func (d *Deps) handleRevokeSession(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	if err := d.St.Q.RevokeRefreshTokenByID(r.Context(), db.RevokeRefreshTokenByIDParams{ID: id, UserID: uid}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not revoke session")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (d *Deps) handleRevokeAllSessions(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	if err := d.St.Q.RevokeAllUserRefreshTokens(r.Context(), uid); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not revoke sessions")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
