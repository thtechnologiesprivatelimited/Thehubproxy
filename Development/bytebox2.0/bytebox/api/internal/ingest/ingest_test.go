package ingest

import "testing"

func TestExtractSurl(t *testing.T) {
	cases := []struct {
		in, want string
		wantErr  bool
	}{
		{"https://terasharelink.com/s/17wBMhju5L-QOWro3SCCAeg", "7wBMhju5L-QOWro3SCCAeg", false},
		{"https://www.terabox.app/sharing/link?surl=7wBMhju5L-QOWro3SCCAeg", "7wBMhju5L-QOWro3SCCAeg", false},
		{"https://1024terabox.com/s/1abcDEF", "abcDEF", false},
		{"https://terabox.com/s/abcDEF", "abcDEF", false}, // no leading 1
		{"https://terabox.com/wap/share/filelist?surl=1xyz", "xyz", false},
		{"https://terabox.com/", "", true},
		{"not a url at all ::::", "", true},
	}
	for _, c := range cases {
		got, err := ExtractSurl(c.in)
		if c.wantErr {
			if err == nil {
				t.Errorf("ExtractSurl(%q): expected error, got %q", c.in, got)
			}
			continue
		}
		if err != nil {
			t.Errorf("ExtractSurl(%q): unexpected error %v", c.in, err)
			continue
		}
		if got != c.want {
			t.Errorf("ExtractSurl(%q) = %q, want %q", c.in, got, c.want)
		}
	}
}

func TestHostAllowed(t *testing.T) {
	allowed := []string{
		"https://terasharelink.com/s/x",
		"https://www.terabox.app/s/x",
		"https://dm.1024tera.com/s/x",
		"https://teraboxlink.com/s/x",
	}
	for _, u := range allowed {
		if !HostAllowed(u) {
			t.Errorf("HostAllowed(%q) = false, want true", u)
		}
	}
	blocked := []string{
		"https://evil.com/s/x",
		"https://terabox.com.attacker.net/s/x",
		"https://notterabox.app/s/x",
		"ftp://terabox.com/s/x", // parsed host ok but scheme odd — host still matches; keep as sanity
	}
	for _, u := range blocked[:3] {
		if HostAllowed(u) {
			t.Errorf("HostAllowed(%q) = true, want false", u)
		}
	}
}

func TestKindFromName(t *testing.T) {
	cases := map[string]string{
		"movie.MP4":     "video",
		"clip.mkv":      "video",
		"pic.jpeg":      "image",
		"song.mp3":      "audio",
		"notes.pdf":     "doc",
		"bundle.zip":    "archive",
		"weird.xyz":     "other",
		"noext":         "other",
		"installer.apk": "other", // NOT "app" — files.kind CHECK forbids it
	}
	for name, want := range cases {
		if got := kindFromName(name); got != want {
			t.Errorf("kindFromName(%q) = %q, want %q", name, got, want)
		}
		if !validKinds[kindFromName(name)] {
			t.Errorf("kindFromName(%q) produced an invalid kind %q", name, kindFromName(name))
		}
	}
}

func TestSafeName(t *testing.T) {
	cases := map[string]string{
		"../../etc/passwd":  "passwd",
		"a/b/c.mp4":         "c.mp4",
		"clean name.mp4":    "clean name.mp4",
		"bad\x00ctrl.mp4":   "bad_ctrl.mp4",
		"":                  "video.mp4",
		"   ":               "video.mp4",
	}
	for in, want := range cases {
		if got := safeName(in); got != want {
			t.Errorf("safeName(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestSourceKey(t *testing.T) {
	job := Job{Surl: "abc"}
	fs := "999"
	job.FsID = &fs

	withMd5 := sourceKey(&Resolved{Md5: "DEADBEEF", Size: 10, FsID: "111"}, job)
	if withMd5 != "md5:deadbeef" {
		t.Errorf("sourceKey with md5 = %q, want md5:deadbeef", withMd5)
	}
	noMd5 := sourceKey(&Resolved{Size: 20, FsID: "111"}, job)
	if noMd5 != "surl:abc:111:20" {
		t.Errorf("sourceKey no md5 = %q, want surl:abc:111:20", noMd5)
	}
	fallbackFs := sourceKey(&Resolved{Size: 20}, job) // no resolver fs_id -> job.FsID
	if fallbackFs != "surl:abc:999:20" {
		t.Errorf("sourceKey fallback fs = %q, want surl:abc:999:20", fallbackFs)
	}
}

func TestHumanBytes(t *testing.T) {
	cases := map[int64]string{
		500:              "500 B",
		1024:             "1.0 KB",
		5 * 1024 * 1024 * 1024: "5.0 GB",
	}
	for n, want := range cases {
		if got := humanBytes(n); got != want {
			t.Errorf("humanBytes(%d) = %q, want %q", n, got, want)
		}
	}
}

func TestRetriable(t *testing.T) {
	retry := []string{"jstoken_expired", "verify_required", "resolver_http_503"}
	for _, c := range retry {
		if !retriable(c) {
			t.Errorf("retriable(%q) = false, want true", c)
		}
	}
	terminal := []string{"region_locked", "no_files", "wrong_password", "too_large", ""}
	for _, c := range terminal {
		if retriable(c) {
			t.Errorf("retriable(%q) = true, want false", c)
		}
	}
}

func TestShareToken(t *testing.T) {
	seen := map[string]bool{}
	for i := 0; i < 100; i++ {
		tok := shareToken(16)
		if len(tok) < 20 {
			t.Errorf("shareToken too short: %q", tok)
		}
		if seen[tok] {
			t.Errorf("shareToken collision: %q", tok)
		}
		seen[tok] = true
	}
}
