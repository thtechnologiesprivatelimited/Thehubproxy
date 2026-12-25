package auth

import (
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestPasswordRoundTrip(t *testing.T) {
	hash, err := HashPassword("mandi@0300")
	if err != nil {
		t.Fatal(err)
	}
	if err := VerifyPassword("mandi@0300", hash); err != nil {
		t.Fatalf("correct password rejected: %v", err)
	}
	if err := VerifyPassword("wrong", hash); err != ErrPasswordMismatch {
		t.Fatalf("wrong password accepted: %v", err)
	}
	hash2, _ := HashPassword("mandi@0300")
	if hash == hash2 {
		t.Fatal("salts must differ between hashes")
	}
}

func TestAccessTokenRoundTrip(t *testing.T) {
	secret := []byte("test-secret")
	user, role, tenant := uuid.New(), uuid.New(), uuid.New()
	now := time.Now()

	token, err := IssueAccessToken(secret, user, role, tenant, 3, now)
	if err != nil {
		t.Fatal(err)
	}
	claims, err := ParseAccessToken(secret, token)
	if err != nil {
		t.Fatal(err)
	}
	if claims.Subject != user.String() || claims.RoleID != role || claims.TID != tenant || claims.PermV != 3 {
		t.Fatalf("claims mismatch: %+v", claims)
	}

	if _, err := ParseAccessToken([]byte("other-secret"), token); err == nil {
		t.Fatal("token verified with wrong secret")
	}
	expired, _ := IssueAccessToken(secret, user, role, tenant, 3, now.Add(-25*time.Hour))
	if _, err := ParseAccessToken(secret, expired); err == nil {
		t.Fatal("expired token accepted")
	}
}

func TestRefreshTokenHashing(t *testing.T) {
	token, digest, err := NewRefreshToken()
	if err != nil {
		t.Fatal(err)
	}
	if HashRefreshToken(token) != digest {
		t.Fatal("digest mismatch")
	}
	token2, digest2, _ := NewRefreshToken()
	if token == token2 || digest == digest2 {
		t.Fatal("refresh tokens must be unique")
	}
}
