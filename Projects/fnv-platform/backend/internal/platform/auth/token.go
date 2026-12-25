package auth

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
)

// Claims per SRS Section 10: sub (user), role (role ID), perm_v (permission
// set version, bumped to force re-auth on permission change or deactivation),
// tid (tenant).
type Claims struct {
	RoleID uuid.UUID `json:"role"`
	PermV  int       `json:"perm_v"`
	TID    uuid.UUID `json:"tid"`
	jwt.RegisteredClaims
}

const AccessTokenTTL = 12 * time.Hour // FR-NFR-16 requires <= 24h

var ErrInvalidToken = errors.New("auth: invalid token")

func IssueAccessToken(secret []byte, userID, roleID, tenantID uuid.UUID, permV int, now time.Time) (string, error) {
	claims := Claims{
		RoleID: roleID,
		PermV:  permV,
		TID:    tenantID,
		RegisteredClaims: jwt.RegisteredClaims{
			Subject:   userID.String(),
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(now.Add(AccessTokenTTL)),
		},
	}
	return jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString(secret)
}

func ParseAccessToken(secret []byte, token string) (*Claims, error) {
	parsed, err := jwt.ParseWithClaims(token, &Claims{}, func(t *jwt.Token) (any, error) {
		if t.Method != jwt.SigningMethodHS256 {
			return nil, ErrInvalidToken
		}
		return secret, nil
	})
	if err != nil || !parsed.Valid {
		return nil, ErrInvalidToken
	}
	claims, ok := parsed.Claims.(*Claims)
	if !ok {
		return nil, ErrInvalidToken
	}
	return claims, nil
}

// NewRefreshToken returns the opaque token given to the client and the SHA-256
// hex digest stored server-side. Refresh tokens rotate on every use; reuse of
// a rotated token is rejected (FR-NFR-16, TC-NFR-09).
func NewRefreshToken() (token string, digest string, err error) {
	raw := make([]byte, 32)
	if _, err = rand.Read(raw); err != nil {
		return "", "", err
	}
	token = base64.RawURLEncoding.EncodeToString(raw)
	return token, HashRefreshToken(token), nil
}

func HashRefreshToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}
