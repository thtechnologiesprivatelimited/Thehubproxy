// Package auth provides JWT issue/verify, phone-OTP, password hashing, social
// sign-in verification, and role middleware.
package auth

import (
	"errors"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
)

type Manager struct {
	secret     []byte
	issuer     string
	accessTTL  time.Duration
	refreshTTL time.Duration
}

func NewManager(secret, issuer string, accessTTL, refreshTTL time.Duration) *Manager {
	return &Manager{secret: []byte(secret), issuer: issuer, accessTTL: accessTTL, refreshTTL: refreshTTL}
}

func (m *Manager) RefreshTTL() time.Duration { return m.refreshTTL }

// Claims carries the user id, role and token type. Role is embedded so RBAC
// middleware never has to hit the DB on the hot path.
type Claims struct {
	Role      string `json:"role"`
	TokenType string `json:"typ"` // "access"
	jwt.RegisteredClaims
}

type Tokens struct {
	AccessToken  string `json:"access_token"`
	RefreshToken string `json:"refresh_token"`
	ExpiresIn    int64  `json:"expires_in"`
}

// IssueAccess mints a stateless access JWT. Refresh tokens are opaque random
// strings stored (hashed) in Postgres — minted separately by the handler so they
// can be rotated/revoked.
func (m *Manager) IssueAccess(userID uuid.UUID, role string) (string, int64, error) {
	now := time.Now()
	c := Claims{
		Role:      role,
		TokenType: "access",
		RegisteredClaims: jwt.RegisteredClaims{
			Subject:   userID.String(),
			Issuer:    m.issuer,
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(now.Add(m.accessTTL)),
		},
	}
	tok, err := jwt.NewWithClaims(jwt.SigningMethodHS256, c).SignedString(m.secret)
	return tok, int64(m.accessTTL.Seconds()), err
}

func (m *Manager) Parse(token string) (*Claims, error) {
	var c Claims
	_, err := jwt.ParseWithClaims(token, &c, func(t *jwt.Token) (any, error) {
		if _, ok := t.Method.(*jwt.SigningMethodHMAC); !ok {
			return nil, errors.New("unexpected signing method")
		}
		return m.secret, nil
	}, jwt.WithIssuer(m.issuer))
	if err != nil {
		return nil, err
	}
	return &c, nil
}

func (c *Claims) UserID() (uuid.UUID, error) { return uuid.Parse(c.Subject) }
