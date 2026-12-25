package httpapi

import (
	"strings"
	"testing"
)

// TestDetectKind asserts the extension→kind mapping required by the spec.
func TestDetectKind(t *testing.T) {
	cases := []struct {
		name string
		want string
	}{
		// image
		{"photo.jpg", "image"},
		{"photo.png", "image"},
		{"sticker.webp", "image"},
		{"anim.gif", "image"},
		// video
		{"clip.mp4", "video"},
		{"movie.mkv", "video"},
		{"recording.mov", "video"},
		{"old.avi", "video"},
		// doc
		{"report.pdf", "doc"},
		{"resume.docx", "doc"},
		{"budget.xlsx", "doc"},
		{"deck.pptx", "doc"},
		// archive
		{"bundle.zip", "archive"},
		{"backup.rar", "archive"},
		{"data.7z", "archive"},
		// app
		{"build.apk", "app"},
		{"installer.exe", "app"},
		{"app.ipa", "app"},
		{"image.dmg", "app"},
		// audio
		{"song.mp3", "audio"},
		{"voice.m4a", "audio"},
		// other / unknown
		{"mystery.xyz", "other"},
		{"noextension", "other"},
		// case-insensitivity sanity check (impl lowercases)
		{"PHOTO.JPG", "image"},
		{"CLIP.MP4", "video"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := detectKind(c.name); got != c.want {
				t.Errorf("detectKind(%q) = %q, want %q", c.name, got, c.want)
			}
		})
	}
}

// TestCopyName asserts the duplicate-name derivation, with and without an ext.
func TestCopyName(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"clip.mp4", "clip (copy).mp4"},
		{"noext", "noext (copy)"},
	}
	for _, c := range cases {
		t.Run(c.in, func(t *testing.T) {
			if got := copyName(c.in); got != c.want {
				t.Errorf("copyName(%q) = %q, want %q", c.in, got, c.want)
			}
		})
	}
}

// TestRandomToken verifies the token is non-empty, URL-safe, and unpredictable.
func TestRandomToken(t *testing.T) {
	const n = 16
	a := randomToken(n)
	b := randomToken(n)

	if a == "" {
		t.Fatal("randomToken(16) returned empty string")
	}

	// base64.RawURLEncoding charset: A-Z a-z 0-9 - _ (no padding '=').
	const urlSafe = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_"
	for _, r := range a {
		if !strings.ContainsRune(urlSafe, r) {
			t.Errorf("randomToken produced non-url-safe char %q in %q", r, a)
		}
	}

	if a == b {
		t.Errorf("two calls to randomToken returned identical tokens %q", a)
	}
}
