package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5/pgconn"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

var usernameRe = regexp.MustCompile(`^[a-z0-9_]{3,20}$`)

// emailRe is a pragmatic format check (not full RFC 5322) — enough to reject
// obviously-malformed addresses at registration.
var emailRe = regexp.MustCompile(`^[^@\s]+@[^@\s]+\.[^@\s]+$`)

// handleLookupUser resolves another user by exact email or referral code, so the
// chat UI can start a conversation. Returns only a minimal public profile.
func (d *Deps) handleLookupUser(w http.ResponseWriter, r *http.Request) {
	me, _ := userID(r)
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if q == "" {
		writeErr(w, http.StatusBadRequest, "invalid_input", "an email or referral code is required")
		return
	}
	var u db.User
	var err error
	if strings.Contains(q, "@") {
		email := strings.ToLower(q)
		u, err = d.St.Q.GetUserByEmail(r.Context(), &email)
	} else {
		u, err = d.St.Q.GetUserByReferralCode(r.Context(), strings.ToUpper(q))
	}
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "no ByteBox user matches that")
		return
	}
	if u.ID == me {
		writeErr(w, http.StatusBadRequest, "self", "that's you")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"id": u.ID, "name": u.DisplayName, "avatar_url": u.AvatarUrl})
}

// userJSON is the sanitized user shape returned to clients (never the hash).
func userJSON(u db.User) map[string]any {
	return map[string]any{
		"id":             u.ID,
		"email":          u.Email,
		"phone":          u.Phone,
		"username":       u.Username,
		"display_name":   u.DisplayName,
		"avatar_url":     u.AvatarUrl,
		"bio":            u.Bio,
		"plan":           u.Plan,
		"quota_bytes":    u.QuotaBytes,
		"used_bytes":     u.UsedBytes,
		"email_verified": u.EmailVerified,
		"phone_verified": u.PhoneVerified,
		"created_at":     u.CreatedAt,
	}
}

func planJSON(p db.Plan) map[string]any {
	return map[string]any{
		"id":                p.ID,
		"name":              p.Name,
		"quota_bytes":       p.QuotaBytes,
		"max_file_bytes":    p.MaxFileBytes,
		"speed_unthrottled": p.SpeedUnthrottled,
		"price_inr":         p.PriceInr,
		"features":          json.RawMessage(p.Features),
	}
}

func (d *Deps) handleMe(w http.ResponseWriter, r *http.Request) {
	uid, ok := userID(r)
	if !ok {
		writeErr(w, http.StatusUnauthorized, "unauthorized", "no session")
		return
	}
	u, err := d.St.Q.GetUserByID(r.Context(), uid)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "account not found")
		return
	}
	resp := userJSON(u)
	// Backup-storage indicator: logical bytes in the permanent vault.
	if n, berr := d.St.Q.SumBackupBytes(r.Context(), uid); berr == nil {
		resp["backup_bytes"] = n
	}
	writeJSON(w, http.StatusOK, resp)
}

func (d *Deps) handleUpdateMe(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	var body struct {
		DisplayName *string `json:"display_name"`
		AvatarURL   *string `json:"avatar_url"`
		Username    *string `json:"username"`
		Bio         *string `json:"bio"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if body.Bio != nil {
		b := strings.TrimSpace(*body.Bio)
		if len([]rune(b)) > 160 {
			writeErr(w, http.StatusBadRequest, "invalid_bio", "bio must be 160 characters or fewer")
			return
		}
		body.Bio = &b
	}
	if body.Username != nil {
		uname := strings.ToLower(strings.TrimSpace(*body.Username))
		if !usernameRe.MatchString(uname) {
			writeErr(w, http.StatusBadRequest, "invalid_username", "3–20 chars, lowercase letters, numbers, underscore")
			return
		}
		body.Username = &uname
	}
	u, err := d.St.Q.UpdateUserProfile(r.Context(), db.UpdateUserProfileParams{
		ID:          uid,
		DisplayName: body.DisplayName,
		AvatarUrl:   body.AvatarURL,
		Username:    body.Username,
		Bio:         body.Bio,
	})
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" { // unique_violation
			writeErr(w, http.StatusConflict, "username_taken", "that username is already taken")
			return
		}
		writeErr(w, http.StatusInternalServerError, "db_error", "could not update profile")
		return
	}
	writeJSON(w, http.StatusOK, userJSON(u))
}

// handleCheckUsername powers the live "available / taken" indicator while typing.
// ?u=<name>. Always 200 with {available, valid, reason}. The caller's own current
// username reads as available (so re-saving it isn't blocked).
func (d *Deps) handleCheckUsername(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	uname := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("u")))
	if !usernameRe.MatchString(uname) {
		writeJSON(w, http.StatusOK, map[string]any{"available": false, "valid": false, "reason": "3–20 chars: a–z, 0–9, underscore"})
		return
	}
	if u, err := d.St.Q.GetUserByID(r.Context(), uid); err == nil && u.Username != nil && *u.Username == uname {
		writeJSON(w, http.StatusOK, map[string]any{"available": true, "valid": true})
		return
	}
	taken, err := d.St.Q.UsernameTaken(r.Context(), &uname)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not check username")
		return
	}
	if taken {
		writeJSON(w, http.StatusOK, map[string]any{"available": false, "valid": true, "reason": "Username already taken"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"available": true, "valid": true})
}

func (d *Deps) handleListPlans(w http.ResponseWriter, r *http.Request) {
	plans, err := d.St.Q.ListPlans(r.Context())
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load plans")
		return
	}
	out := make([]map[string]any, 0, len(plans))
	for _, p := range plans {
		out = append(out, planJSON(p))
	}
	writeJSON(w, http.StatusOK, map[string]any{"plans": out})
}
