package httpapi

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

const (
	emailCodeTTL     = 15 * time.Minute
	emailMaxAttempts = 5
)

// sendVerificationCode generates a fresh 6-digit code, stores it hashed (with a
// short expiry, resetting attempts), and emails it off the request path. The
// code is stored even when SMTP is disabled so a dev can read it from the DB.
func (d *Deps) sendVerificationCode(ctx context.Context, userID uuid.UUID, toEmail, name string) {
	code := randomCode6()
	if err := d.St.Q.UpsertEmailCode(ctx, db.UpsertEmailCodeParams{
		UserID:    userID,
		CodeHash:  sha256hex(code),
		ExpiresAt: time.Now().Add(emailCodeTTL),
	}); err != nil {
		d.Log.Warn("email verify: could not store code", "user", userID, "err", err)
		return
	}
	if d.Email == nil || !d.Email.Enabled() {
		d.Log.Warn("email verify: SMTP not configured — code not emailed", "user", userID)
		return
	}
	greeting := "there"
	if n := strings.TrimSpace(name); n != "" {
		greeting = strings.SplitN(n, " ", 2)[0]
	}
	subject := "Your ByteBox verification code"
	body := fmt.Sprintf(
		"Hi %s,\n\nYour ByteBox verification code is: %s\n\nIt expires in 15 minutes. "+
			"If you didn't create a ByteBox account, you can safely ignore this email.\n\n— ByteBox",
		greeting, code)
	go func() {
		if err := d.Email.Send(toEmail, subject, body); err != nil {
			d.Log.Warn("email verify: send failed", "user", userID, "err", err)
		}
	}()
}

// handleVerifyEmail checks a 6-digit code and marks the caller's email verified.
func (d *Deps) handleVerifyEmail(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	var body struct {
		Code string `json:"code"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	code := strings.TrimSpace(body.Code)
	if len(code) != 6 {
		writeErr(w, http.StatusBadRequest, "invalid_code", "enter the 6-digit code")
		return
	}
	rec, err := d.St.Q.GetEmailCode(r.Context(), uid)
	if err != nil {
		// No pending code — treat an already-verified account as success (idempotent).
		if u, uerr := d.St.Q.GetUserByID(r.Context(), uid); uerr == nil && u.EmailVerified {
			writeJSON(w, http.StatusOK, userJSON(u))
			return
		}
		writeErr(w, http.StatusBadRequest, "no_code", "no verification pending — request a new code")
		return
	}
	if time.Now().After(rec.ExpiresAt) {
		writeErr(w, http.StatusBadRequest, "code_expired", "that code expired — request a new one")
		return
	}
	if rec.Attempts >= emailMaxAttempts {
		writeErr(w, http.StatusTooManyRequests, "too_many_attempts", "too many attempts — request a new code")
		return
	}
	if sha256hex(code) != rec.CodeHash {
		_ = d.St.Q.IncEmailCodeAttempts(r.Context(), uid)
		writeErr(w, http.StatusBadRequest, "wrong_code", "incorrect code")
		return
	}
	_ = d.St.Q.SetEmailVerified(r.Context(), uid)
	_ = d.St.Q.DeleteEmailCode(r.Context(), uid)
	u, err := d.St.Q.GetUserByID(r.Context(), uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load account")
		return
	}
	writeJSON(w, http.StatusOK, userJSON(u))
}

// handleResendEmailCode re-sends a verification code to the caller's email.
func (d *Deps) handleResendEmailCode(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	u, err := d.St.Q.GetUserByID(r.Context(), uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "account lookup failed")
		return
	}
	if u.Email == nil || *u.Email == "" {
		writeErr(w, http.StatusBadRequest, "no_email", "no email on this account")
		return
	}
	if u.EmailVerified {
		writeJSON(w, http.StatusOK, map[string]any{"verified": true})
		return
	}
	d.sendVerificationCode(r.Context(), uid, *u.Email, u.DisplayName)
	writeJSON(w, http.StatusOK, map[string]any{"sent": true})
}
