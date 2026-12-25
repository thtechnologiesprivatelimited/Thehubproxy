package entitlement

import "testing"

// The gate must FAIL CLOSED. Every malformed or missing input has to land on the
// free tier — a parse error that returned a zero Limits, or that fell through to
// the premium ceiling, would hand out paid capacity to everyone and would do it
// silently.
func TestFromFeaturesFailsClosed(t *testing.T) {
	for _, tc := range []struct {
		name string
		raw  string
	}{
		{"nil", ""},
		{"empty object", `{}`},
		{"malformed json", `{"max_pinned_chats":`},
		{"wrong type", `{"max_pinned_chats": "ten"}`},
		{"null value", `{"max_pinned_chats": null}`},
		{"negative", `{"max_pinned_chats": -3}`},
		{"unrelated keys only", `{"ads": false, "video_quality": "1080p"}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := FromFeatures([]byte(tc.raw))
			if got.MaxPinnedChats != Defaults.MaxPinnedChats {
				t.Fatalf("MaxPinnedChats = %d, want the free default %d", got.MaxPinnedChats, Defaults.MaxPinnedChats)
			}
		})
	}
}

func TestFromFeaturesReadsTheCap(t *testing.T) {
	if got := FromFeatures([]byte(`{"ads": false, "max_pinned_chats": 10}`)); got.MaxPinnedChats != 10 {
		t.Fatalf("MaxPinnedChats = %d, want 10", got.MaxPinnedChats)
	}
	// An explicit 0 is a real setting ("pinning off"), NOT an absent key, so it
	// must survive rather than being replaced by the default.
	if got := FromFeatures([]byte(`{"max_pinned_chats": 0}`)); got.MaxPinnedChats != 0 {
		t.Fatalf("explicit 0 became %d — an absent key and a deliberate 0 are being confused", got.MaxPinnedChats)
	}
}

// The default must never be more generous than the paid tier, or the fallback
// becomes an upgrade.
func TestDefaultsAreTheLeastGenerousTier(t *testing.T) {
	premium := FromFeatures([]byte(`{"max_pinned_chats": 10}`))
	if Defaults.MaxPinnedChats > premium.MaxPinnedChats {
		t.Fatalf("default cap %d exceeds premium %d", Defaults.MaxPinnedChats, premium.MaxPinnedChats)
	}
}
