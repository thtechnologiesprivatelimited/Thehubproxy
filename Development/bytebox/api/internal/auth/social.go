package auth

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"time"
)

// SocialUser is the normalized identity returned by a verified social ID token.
type SocialUser struct {
	Subject string // provider's stable user id (the token "sub")
	Email   string
	Name    string
}

var ErrNotImplemented = errors.New("provider verification not implemented")

// SocialVerifier verifies Google/Apple ID tokens server-side.
type SocialVerifier struct {
	googleClientID string
	appleClientID  string
	http           *http.Client
}

func NewSocialVerifier(googleClientID, appleClientID string) *SocialVerifier {
	return &SocialVerifier{
		googleClientID: googleClientID,
		appleClientID:  appleClientID,
		http:           &http.Client{Timeout: 10 * time.Second},
	}
}

// VerifyGoogle validates a Google ID token via the tokeninfo endpoint and checks
// the audience matches our client id. Good enough for an MVP; swap to local JWKS
// verification if call volume warrants.
func (v *SocialVerifier) VerifyGoogle(ctx context.Context, idToken string) (*SocialUser, error) {
	if v.googleClientID == "" {
		return nil, fmt.Errorf("google sign-in not configured")
	}
	endpoint := "https://oauth2.googleapis.com/tokeninfo?" + url.Values{"id_token": {idToken}}.Encode()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	resp, err := v.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("google: invalid id token (status %d)", resp.StatusCode)
	}
	var payload struct {
		Aud           string `json:"aud"`
		Sub           string `json:"sub"`
		Email         string `json:"email"`
		EmailVerified string `json:"email_verified"`
		Name          string `json:"name"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return nil, err
	}
	if payload.Aud != v.googleClientID {
		return nil, fmt.Errorf("google: audience mismatch")
	}
	if payload.Sub == "" {
		return nil, fmt.Errorf("google: missing subject")
	}
	return &SocialUser{Subject: payload.Sub, Email: payload.Email, Name: payload.Name}, nil
}

// VerifyApple validates a Sign in with Apple identity token. Wired for the iOS
// phase — implement with Apple's JWKS (https://appleid.apple.com/auth/keys) and
// audience == APPLE_CLIENT_ID before shipping the iOS build.
func (v *SocialVerifier) VerifyApple(ctx context.Context, idToken string) (*SocialUser, error) {
	return nil, ErrNotImplemented
}
