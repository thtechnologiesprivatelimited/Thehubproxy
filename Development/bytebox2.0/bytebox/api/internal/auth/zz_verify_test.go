package auth

import "testing"

// TestPasswordHashAndCheck verifies bcrypt round-trips, rejects wrong inputs,
// and is salted (two hashes of the same plaintext differ).
func TestPasswordHashAndCheck(t *testing.T) {
	const plain = "correct horse battery staple"

	hash, err := HashPassword(plain)
	if err != nil {
		t.Fatalf("HashPassword returned error: %v", err)
	}
	if hash == "" {
		t.Fatal("HashPassword returned empty hash")
	}

	if !CheckPassword(hash, plain) {
		t.Error("CheckPassword(hash, correct password) = false, want true")
	}

	if CheckPassword(hash, "wrong password") {
		t.Error("CheckPassword(hash, wrong password) = true, want false")
	}

	// bcrypt embeds a random salt, so hashing the same plaintext twice must
	// produce different stored hashes (both still verifying).
	hash2, err := HashPassword(plain)
	if err != nil {
		t.Fatalf("second HashPassword returned error: %v", err)
	}
	if hash == hash2 {
		t.Error("two hashes of the same password are identical; expected salted (different)")
	}
	if !CheckPassword(hash2, plain) {
		t.Error("CheckPassword(hash2, correct password) = false, want true")
	}
}
