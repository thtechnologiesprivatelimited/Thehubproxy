package httpapi

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/netsphereofficial-jpg/bytebox-api/internal/auth"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/msg91widget"
	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// handleMSG91Verify is phone login via the MSG91 OTP widget. The client runs the
// hosted widget (send + verify the SMS code through MSG91's DLT config) and posts
// the resulting access token; we confirm it server-side, read the verified phone
// from MSG91's response (never a client field), and issue a session — creating
// the user on first sight.
func (d *Deps) handleMSG91Verify(w http.ResponseWriter, r *http.Request) {
	var body struct {
		AccessToken string `json:"access_token"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if d.MSG91Widget == nil || !d.MSG91Widget.Enabled() {
		writeErr(w, http.StatusServiceUnavailable, "otp_unavailable", "phone verification isn't available right now")
		return
	}
	if body.AccessToken == "" {
		writeErr(w, http.StatusBadRequest, "invalid_input", "access_token is required")
		return
	}
	verified, err := d.MSG91Widget.Verify(r.Context(), body.AccessToken)
	if err != nil {
		d.Log.Warn("msg91 widget verify failed", "err", err)
		writeErr(w, http.StatusUnauthorized, "invalid_token", "couldn't verify your phone")
		return
	}
	phone := msg91widget.NormalizePhone(verified)
	u, err := d.St.Q.GetUserByPhone(r.Context(), &phone)
	if errors.Is(err, pgx.ErrNoRows) {
		u, err = d.St.Q.CreateUser(r.Context(), db.CreateUserParams{
			Phone:         &phone,
			DisplayName:   phone,
			PhoneVerified: true,
		})
		if err == nil {
			_, _ = d.St.Q.CreateIdentity(r.Context(), db.CreateIdentityParams{
				UserID: u.ID, Provider: "phone", Subject: phone,
			})
		}
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not resolve account")
		return
	}
	d.issueSession(w, r, u, http.StatusOK)
}

const roleUser = "user"

// issueSession mints an access JWT + a rotating opaque refresh token (stored
// hashed) and writes the standard auth envelope.
func (d *Deps) issueSession(w http.ResponseWriter, r *http.Request, u db.User, status int) {
	// Single chokepoint for every sign-in path (password / OTP / MSG91 / Google /
	// Apple / refresh): a suspended or deleted account can never mint a session.
	if u.Status != "active" {
		writeErr(w, http.StatusForbidden, "account_suspended", "this account is not active")
		return
	}
	access, expiresIn, err := d.JWT.IssueAccess(u.ID, roleUser)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "token_error", "could not issue token")
		return
	}
	refresh := randomToken(32)
	if _, err := d.St.Q.CreateRefreshToken(r.Context(), db.CreateRefreshTokenParams{
		UserID:    u.ID,
		TokenHash: sha256hex(refresh),
		UserAgent: strPtr(r.UserAgent()),
		ExpiresAt: time.Now().Add(d.JWT.RefreshTTL()),
	}); err != nil {
		writeErr(w, http.StatusInternalServerError, "token_error", "could not persist session")
		return
	}
	writeJSON(w, status, map[string]any{
		"access_token":  access,
		"refresh_token": refresh,
		"expires_in":    expiresIn,
		"user":          userJSON(u),
	})
}

func (d *Deps) handleRegister(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Email        string `json:"email"`
		Password     string `json:"password"`
		DisplayName  string `json:"display_name"`
		ReferralCode string `json:"referral_code"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	body.Email = strings.ToLower(strings.TrimSpace(body.Email))
	if body.Email == "" || len(body.Password) < 8 {
		writeErr(w, http.StatusBadRequest, "invalid_input", "email and an 8+ char password are required")
		return
	}
	if !emailRe.MatchString(body.Email) {
		writeErr(w, http.StatusBadRequest, "invalid_email", "enter a valid email address")
		return
	}
	if _, err := d.St.Q.GetUserByEmail(r.Context(), &body.Email); err == nil {
		writeErr(w, http.StatusConflict, "email_taken", "an account with this email already exists")
		return
	}
	hash, err := auth.HashPassword(body.Password)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "hash_error", "could not hash password")
		return
	}
	name := body.DisplayName
	if name == "" {
		name = strings.SplitN(body.Email, "@", 2)[0]
	}
	u, err := d.St.Q.CreateUser(r.Context(), db.CreateUserParams{
		Email:        &body.Email,
		PasswordHash: &hash,
		DisplayName:  name,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not create user")
		return
	}
	_, _ = d.St.Q.CreateIdentity(r.Context(), db.CreateIdentityParams{
		UserID: u.ID, Provider: "password", Subject: body.Email,
	})
	// New email accounts start unverified; email a 6-digit code. The app blocks
	// the account at a verify screen until it's confirmed.
	d.sendVerificationCode(r.Context(), u.ID, body.Email, name)
	if body.ReferralCode != "" {
		d.applyReferral(r.Context(), u, body.ReferralCode)
	}
	d.notify(r.Context(), u.ID, "system", "Welcome to ByteBox",
		"Your secure cloud storage is ready. Start backing up your files.", "/home")
	// Re-fetch so the issued session reflects any referral quota bump.
	if fresh, err := d.St.Q.GetUserByID(r.Context(), u.ID); err == nil {
		u = fresh
	}
	d.issueSession(w, r, u, http.StatusCreated)
}

func (d *Deps) handleLogin(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Email    string `json:"email"`
		Password string `json:"password"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	body.Email = strings.ToLower(strings.TrimSpace(body.Email))
	u, err := d.St.Q.GetUserByEmail(r.Context(), &body.Email)
	if err != nil || u.PasswordHash == nil || !auth.CheckPassword(*u.PasswordHash, body.Password) {
		writeErr(w, http.StatusUnauthorized, "bad_credentials", "incorrect email or password")
		return
	}
	d.issueSession(w, r, u, http.StatusOK)
}

func (d *Deps) handleOTPRequest(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Phone string `json:"phone"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if body.Phone == "" {
		writeErr(w, http.StatusBadRequest, "invalid_input", "phone is required")
		return
	}
	if err := d.OTP.Request(r.Context(), body.Phone); err != nil {
		writeErr(w, http.StatusTooManyRequests, "otp_throttled", "please wait before requesting another code")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"sent": true})
}

func (d *Deps) handleOTPVerify(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Phone string `json:"phone"`
		Code  string `json:"code"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	ok, err := d.OTP.Verify(r.Context(), body.Phone, body.Code)
	if err != nil || !ok {
		writeErr(w, http.StatusUnauthorized, "bad_otp", "invalid or expired code")
		return
	}
	u, err := d.St.Q.GetUserByPhone(r.Context(), &body.Phone)
	if errors.Is(err, pgx.ErrNoRows) {
		u, err = d.St.Q.CreateUser(r.Context(), db.CreateUserParams{
			Phone:         &body.Phone,
			DisplayName:   body.Phone,
			PhoneVerified: true,
		})
		if err == nil {
			_, _ = d.St.Q.CreateIdentity(r.Context(), db.CreateIdentityParams{
				UserID: u.ID, Provider: "phone", Subject: body.Phone,
			})
		}
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not resolve account")
		return
	}
	d.issueSession(w, r, u, http.StatusOK)
}

func (d *Deps) handleGoogle(w http.ResponseWriter, r *http.Request) {
	var body struct {
		IDToken string `json:"id_token"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	su, err := d.Social.VerifyGoogle(r.Context(), body.IDToken)
	if err != nil {
		writeErr(w, http.StatusUnauthorized, "bad_google_token", "could not verify Google sign-in")
		return
	}
	u, err := d.resolveSocialUser(r, "google", su)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not resolve account")
		return
	}
	d.issueSession(w, r, u, http.StatusOK)
}

func (d *Deps) handleApple(w http.ResponseWriter, r *http.Request) {
	var body struct {
		IDToken string `json:"id_token"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	su, err := d.Social.VerifyApple(r.Context(), body.IDToken)
	if errors.Is(err, auth.ErrNotImplemented) {
		writeErr(w, http.StatusNotImplemented, "not_implemented", "Apple sign-in lands with the iOS build")
		return
	}
	if err != nil {
		writeErr(w, http.StatusUnauthorized, "bad_apple_token", "could not verify Apple sign-in")
		return
	}
	u, err := d.resolveSocialUser(r, "apple", su)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not resolve account")
		return
	}
	d.issueSession(w, r, u, http.StatusOK)
}

// resolveSocialUser finds the user behind a verified social identity, linking by
// email or creating a fresh account as needed.
func (d *Deps) resolveSocialUser(r *http.Request, provider string, su *auth.SocialUser) (db.User, error) {
	if id, err := d.St.Q.GetIdentity(r.Context(), db.GetIdentityParams{Provider: provider, Subject: su.Subject}); err == nil {
		return d.St.Q.GetUserByID(r.Context(), id.UserID)
	}
	email := strings.ToLower(strings.TrimSpace(su.Email))
	if email != "" {
		if u, err := d.St.Q.GetUserByEmail(r.Context(), &email); err == nil {
			_, _ = d.St.Q.CreateIdentity(r.Context(), db.CreateIdentityParams{UserID: u.ID, Provider: provider, Subject: su.Subject})
			return u, nil
		}
	}
	name := su.Name
	if name == "" && email != "" {
		name = strings.SplitN(email, "@", 2)[0]
	}
	u, err := d.St.Q.CreateUser(r.Context(), db.CreateUserParams{
		Email:         strPtr(email),
		DisplayName:   name,
		EmailVerified: email != "",
	})
	if err != nil {
		return db.User{}, err
	}
	_, _ = d.St.Q.CreateIdentity(r.Context(), db.CreateIdentityParams{UserID: u.ID, Provider: provider, Subject: su.Subject})
	return u, nil
}

func (d *Deps) handleRefresh(w http.ResponseWriter, r *http.Request) {
	var body struct {
		RefreshToken string `json:"refresh_token"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	rt, err := d.St.Q.GetRefreshToken(r.Context(), sha256hex(body.RefreshToken))
	if err != nil || rt.RevokedAt != nil || time.Now().After(rt.ExpiresAt) {
		writeErr(w, http.StatusUnauthorized, "invalid_refresh", "refresh token is invalid or expired")
		return
	}
	u, err := d.St.Q.GetUserByID(r.Context(), rt.UserID)
	if err != nil {
		writeErr(w, http.StatusUnauthorized, "invalid_refresh", "account not found")
		return
	}
	// Rotate: revoke the presented token, issue a fresh session.
	_ = d.St.Q.RevokeRefreshToken(r.Context(), rt.TokenHash)
	d.issueSession(w, r, u, http.StatusOK)
}

func (d *Deps) handleLogout(w http.ResponseWriter, r *http.Request) {
	var body struct {
		RefreshToken string `json:"refresh_token"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if body.RefreshToken != "" {
		_ = d.St.Q.RevokeRefreshToken(r.Context(), sha256hex(body.RefreshToken))
	}
	w.WriteHeader(http.StatusNoContent)
}
