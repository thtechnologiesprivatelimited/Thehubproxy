package httpapi

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/netsphereofficial-jpg/bytebox-api/internal/auth"
)

// urlID parses the {id} path param; writes a 400 and returns ok=false on failure.
func urlID(w http.ResponseWriter, r *http.Request) (uuid.UUID, bool) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "invalid id in path")
		return uuid.Nil, false
	}
	return id, true
}

// userID returns the authenticated user's id (caller is inside Authed).
func userID(r *http.Request) (uuid.UUID, bool) {
	return auth.UserIDFrom(r.Context())
}

func strPtr(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

// randomToken returns a url-safe random string with n bytes of entropy.
func randomToken(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

// sha256hex hashes opaque tokens (refresh tokens) before they touch the DB.
func sha256hex(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

// randomCode6 returns a cryptographically-random 6-digit numeric string (with
// leading zeros), used for email verification codes.
func randomCode6() string {
	b := make([]byte, 4)
	_, _ = rand.Read(b)
	n := (uint32(b[0])<<24 | uint32(b[1])<<16 | uint32(b[2])<<8 | uint32(b[3])) % 1000000
	return fmt.Sprintf("%06d", n)
}

// sanitizeFilename strips control chars and quote/backslash so a user-controlled
// name can't break out of the quoted Content-Disposition header value.
func sanitizeFilename(name string) string {
	cleaned := strings.Map(func(r rune) rune {
		if r < 0x20 || r == '"' || r == '\\' {
			return '_'
		}
		return r
	}, name)
	if cleaned == "" {
		return "download"
	}
	return cleaned
}

func queryInt(r *http.Request, key string, def int32) int32 {
	if v := r.URL.Query().Get(key); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			return int32(n)
		}
	}
	return def
}
