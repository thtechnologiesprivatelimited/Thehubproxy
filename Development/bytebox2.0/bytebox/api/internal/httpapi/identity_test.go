package httpapi

import (
	"testing"

	"github.com/google/uuid"
)

// The shapes below are the REAL ones found in production, not invented ones.
// If this file starts failing, the emit guard has drifted from the storage
// invariant in migrations/0051_identity_backfill.sql and phone numbers are
// reaching users again.

func TestLooksLikePhoneMatchesEveryProdShape(t *testing.T) {
	leaks := []string{
		"+919876543210",    // E.164 — 3,070 rows, the bulk of the leak
		"918349337625",     // no plus, from the old phone-normalisation wreckage
		"9162053289",       // bare 10-digit
		"987 654 3210",     // spaced
		"(987)-654-3210",   // punctuated
		"+1 415 555 2671",  // other country, spaced
		"  +919876543210 ", // padded — trimmed before matching
		"+14155552671",
	}
	for _, s := range leaks {
		if !looksLikePhone(s) {
			t.Errorf("looksLikePhone(%q) = false — this number would reach other users", s)
		}
	}
}

func TestLooksLikePhoneLeavesRealNamesAlone(t *testing.T) {
	// Renaming these would be damage with no privacy gain: on prod every
	// name-with-digits row had phone IS NULL, i.e. the user typed it themselves.
	keep := []string{
		"ahadkhan6363195", "bishalbala741502", "190mdbabu190", "israel786israel7786",
		"112233", // 6 digits — too short to be a phone number
		"नमस्ते", // Devanagari
		"🔥",      // emoji
		"Nikhil S", "Real Name", "sumit001", "user_a3f9c2",
		"", "   ",
		"1234567890123456", // 16 digits — beyond E.164, not a phone number
	}
	for _, s := range keep {
		if looksLikePhone(s) {
			t.Errorf("looksLikePhone(%q) = true — a real name would be wrongly overwritten", s)
		}
	}
}

func TestSafeNameNeverEmitsPII(t *testing.T) {
	handle := "user_a3f9c2"
	cases := []struct {
		name     string
		display  string
		username *string
		want     string
	}{
		{"phone falls back to handle", "+919876543210", &handle, handle},
		{"email falls back to handle", "2301057101@qq.com", &handle, handle},
		{"blank falls back to handle", "", &handle, handle},
		{"real name is kept", "Nikhil S", &handle, "Nikhil S"},
		{"name with digits is kept", "ahadkhan6363195", &handle, "ahadkhan6363195"},
		{"phone with no handle degrades safely", "+919876543210", nil, "ByteBox user"},
		{"blank with no handle degrades safely", "", nil, "ByteBox user"},
	}
	for _, c := range cases {
		if got := safeName(c.display, c.username); got != c.want {
			t.Errorf("%s: safeName(%q) = %q, want %q", c.name, c.display, got, c.want)
		}
	}
}

// Defence in depth: even if a phone-shaped name somehow lands in the column
// (bad import, admin edit, trigger dropped), it must never be emitted — not
// even to a contact, and not even to the person themselves via a viewer path.
func TestViewerNameNeverLeaksEvenToContacts(t *testing.T) {
	me := uuid.MustParse("11111111-1111-1111-1111-111111111111")
	them := uuid.MustParse("22222222-2222-2222-2222-222222222222")
	handle := "user_a3f9c2"
	phone := "+919876543210"
	alias := "Mum"

	if got := viewerName(me, them, phone, &handle, nil); got != handle {
		t.Errorf("stranger sees %q, want %q", got, handle)
	}
	// A saved alias wins — that is the point of aliases — but a phone-shaped
	// display name still never appears.
	withAlias := map[uuid.UUID]*string{them: &alias}
	if got := viewerName(me, them, phone, &handle, withAlias); got != alias {
		t.Errorf("contact with alias sees %q, want %q", got, alias)
	}
	// Contact WITHOUT an alias must NOT fall through to the raw name (the old
	// nameForViewer did exactly that, which is why it was replaced). On prod
	// only 8 of 28 contact rows carry an alias, so this is the common case.
	noAlias := map[uuid.UUID]*string{them: nil}
	if got := viewerName(me, them, phone, &handle, noAlias); got != handle {
		t.Errorf("contact without alias sees %q, want %q — raw name leaked", got, handle)
	}
	// Self-view is also sanitized: a user whose own name is their number sees
	// their handle, which is what the app prompts them to personalise.
	if got := viewerName(me, me, phone, &handle, nil); got != handle {
		t.Errorf("self sees %q, want %q", got, handle)
	}
}

func TestPublicNameForUnauthenticatedSurfaces(t *testing.T) {
	handle := "user_b7c1d2"
	// Public share pages and storefronts have no viewer at all and are the
	// two leaks that were reachable from the open internet.
	if got := publicName("+919876543210", &handle); got != handle {
		t.Errorf("public share/store owner = %q, want %q", got, handle)
	}
	if got := publicName("Nikhil's Vault", &handle); got != "Nikhil's Vault" {
		t.Errorf("public name = %q, want the real name", got)
	}
}
