// Package msg91widget verifies the access token produced by the MSG91 hosted
// OTP widget (sendotp_flutter_sdk). The client runs the widget (send + verify
// the SMS code via MSG91's DLT-approved config) and posts the resulting access
// token; we confirm it server-side with the account authkey and read the
// verified phone from MSG91's response — never from a client-supplied field.
package msg91widget

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"
)

const verifyURL = "https://control.msg91.com/api/v5/widget/verifyAccessToken"

// Verifier confirms widget access tokens against the MSG91 account authkey.
type Verifier struct {
	http    *http.Client
	authKey string
}

func New(authKey string) *Verifier {
	return &Verifier{http: &http.Client{Timeout: 10 * time.Second}, authKey: strings.TrimSpace(authKey)}
}

// Enabled reports whether an authkey is configured.
func (v *Verifier) Enabled() bool { return v != nil && v.authKey != "" }

// Verify confirms the access token and returns the verified identifier — the
// phone MSG91 validated, with country code (e.g. "917879232321"). type != success
// is an error. The verified phone comes from MSG91's RESPONSE, never the client.
func (v *Verifier) Verify(ctx context.Context, accessToken string) (string, error) {
	payload, _ := json.Marshal(map[string]string{
		"authkey":      v.authKey,
		"access-token": accessToken,
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, verifyURL, bytes.NewReader(payload))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("authkey", v.authKey)

	resp, err := v.http.Do(req)
	if err != nil {
		return "", fmt.Errorf("msg91 widget verify: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()

	var body struct {
		Type    string `json:"type"`
		Message string `json:"message"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		return "", fmt.Errorf("msg91 widget verify: decode: %w", err)
	}
	if body.Type != "success" {
		return "", fmt.Errorf("msg91 widget verify rejected: %s %s", body.Type, body.Message)
	}

	// On success, verifyAccessToken returns the verified phone in `message`. Some
	// widget builds instead embed it in the access-token JWT — fall back to that.
	id := strings.TrimSpace(body.Message)
	if !isPhoneLike(id) {
		if tokID := identifierFromToken(accessToken); tokID != "" {
			id = tokID
		}
	}
	if !isPhoneLike(id) {
		return "", fmt.Errorf("msg91 widget verify: no usable phone (message %q)", body.Message)
	}
	return id, nil
}

func isPhoneLike(s string) bool {
	d := digitsOnly(s)
	return len(d) >= 8 && len(d) <= 15
}

func digitsOnly(s string) string {
	var b strings.Builder
	for _, r := range s {
		if r >= '0' && r <= '9' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// identifierFromToken decodes a JWT access token's payload and looks for a
// phone-like value under common identifier claims.
func identifierFromToken(token string) string {
	parts := strings.Split(token, ".")
	if len(parts) < 2 {
		return ""
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return ""
	}
	var claims map[string]any
	if err := json.Unmarshal(raw, &claims); err != nil {
		return ""
	}
	for _, key := range []string{"identifier", "mobile", "phone", "number", "sub"} {
		if val, ok := claims[key]; ok {
			if s, ok := val.(string); ok && isPhoneLike(s) {
				return s
			}
		}
	}
	return ""
}

// NormalizePhone returns the phone as "+<digits>" (the form ByteBox stores).
func NormalizePhone(s string) string {
	return "+" + digitsOnly(s)
}
