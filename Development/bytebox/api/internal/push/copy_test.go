package push

import "testing"

func TestPreview(t *testing.T) {
	tests := []struct {
		name string
		body string
		max  int
		want string
	}{
		{"empty", "", 120, "New post"},
		{"whitespace only", "  \n\n \t ", 120, "New post"},
		{"single line", "Just a caption", 120, "Just a caption"},
		{"trims", "   padded   ", 120, "padded"},
		{
			// The shape the ingester writes. A byte-prefix cut used to put the
			// watch URL in the tray, which is the whole reason Preview exists.
			"auto-post body stops before the URL",
			"🎬 Some Title Here\n\n▶️ Watch the full video:\nhttps://byteboxapp.com/s/abc123",
			120,
			"🎬 Some Title Here",
		},
		{"skips leading blank lines", "\n\n\nReal first line\nsecond", 120, "Real first line"},
		{"truncates with ellipsis", "abcdefghij", 5, "abcde…"},
		{"no ellipsis at exact length", "abcde", 5, "abcde"},
		{"zero max falls back to a sane cap", "short", 0, "short"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := Preview(tc.body, tc.max); got != tc.want {
				t.Fatalf("Preview(%q, %d) = %q, want %q", tc.body, tc.max, got, tc.want)
			}
		})
	}
}

// Truncation must never split a multi-byte character: these bodies are full of
// emoji and Devanagari, and a byte slice would emit a replacement character into
// the one line of copy the user actually reads.
func TestPreviewIsRuneSafe(t *testing.T) {
	body := "🎬🎬🎬🎬🎬🎬"
	got := Preview(body, 3)
	if want := "🎬🎬🎬…"; got != want {
		t.Fatalf("Preview = %q, want %q", got, want)
	}
	for _, r := range got {
		if r == '�' {
			t.Fatalf("Preview produced a replacement character: %q", got)
		}
	}

	hindi := "नमस्ते दुनिया यह एक लंबा शीर्षक है"
	if got := Preview(hindi, 5); len([]rune(got)) != 6 { // 5 runes + the ellipsis
		t.Fatalf("Preview(%q, 5) = %q (%d runes)", hindi, got, len([]rune(got)))
	}
}
