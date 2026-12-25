package ingest

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

func TestMp4Name(t *testing.T) {
	cases := map[string]string{
		"clip.mkv":        "clip.mp4",
		"clip.mp4":        "clip.mp4",
		"clip.MP4":        "clip.MP4", // already mp4, case-insensitively
		"no-extension":    "no-extension.mp4",
		"two.dots.webm":   "two.dots.mp4",
		"trailing.dot.":   "trailing.dot.mp4",
		"movie.1080p.avi": "movie.1080p.mp4",
	}
	for in, want := range cases {
		if got := mp4Name(in); got != want {
			t.Errorf("mp4Name(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestHasHLS(t *testing.T) {
	if hasHLS(nil) {
		t.Error("nil resolve should not report an HLS ladder")
	}
	if hasHLS(&Resolved{}) {
		t.Error("resolve without HLS should not report one")
	}
	if hasHLS(&Resolved{HLS: &ResolvedHLS{Type: "M3U8_AUTO_480"}}) {
		t.Error("HLS with zero segments is not usable")
	}
	if !hasHLS(&Resolved{HLS: &ResolvedHLS{Segments: []string{"https://x/1.ts"}}}) {
		t.Error("HLS with segments should be usable")
	}
}

func TestApplyTeraboxHeaders(t *testing.T) {
	// Non-TeraBox hosts get the UA but never our session cookie.
	req, _ := http.NewRequest(http.MethodGet, "https://example.com/a.ts", nil)
	applyTeraboxHeaders(req, "https://www.terabox.app/", "secret-ndus")
	if req.Header.Get("Cookie") != "" {
		t.Error("cookie leaked to a non-TeraBox host")
	}
	if req.Header.Get("User-Agent") == "" {
		t.Error("User-Agent not set")
	}

	req, _ = http.NewRequest(http.MethodGet, "https://v4.freeterabox.com/video/x.ts", nil)
	applyTeraboxHeaders(req, "https://www.terabox.app/", "secret-ndus")
	if got := req.Header.Get("Cookie"); got != "ndus=secret-ndus" {
		t.Errorf("Cookie = %q, want ndus=secret-ndus", got)
	}
	if got := req.Header.Get("Referer"); got != "https://www.terabox.app/" {
		t.Errorf("Referer = %q", got)
	}

	// Empty referer falls back rather than sending a blank header.
	req, _ = http.NewRequest(http.MethodGet, "https://data.terabox.app/file/x", nil)
	applyTeraboxHeaders(req, "", "")
	if got := req.Header.Get("Referer"); got != "https://www.terabox.app/" {
		t.Errorf("fallback Referer = %q", got)
	}
	if req.Header.Get("Cookie") != "" {
		t.Error("empty ndus should not set a Cookie header")
	}
}

// newTestIngester builds an Ingester with only the fields downloadHLS touches.
func newTestIngester(conc int) *Ingester {
	return &Ingester{dl: &http.Client{}, hlsConcurrency: conc}
}

func TestDownloadHLSRejectsEmptyPlaylist(t *testing.T) {
	if _, err := newTestIngester(4).downloadHLS(context.Background(), nil, "", 0, nil); err == nil {
		t.Fatal("expected an error for an empty playlist")
	}
}

func TestDownloadHLSFetchesEverySegmentInOrder(t *testing.T) {
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("ffmpeg not installed")
	}
	// Serve real MPEG-TS so ffmpeg can actually remux it: build one tiny clip,
	// then hand out its bytes split into N parts.
	ts := buildTestTS(t)
	const parts = 6
	chunk := len(ts) / parts
	var served atomic.Int64

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var i int
		if _, err := fmt.Sscanf(r.URL.Path, "/seg/%d.ts", &i); err != nil || i < 0 || i >= parts {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		start := i * chunk
		end := start + chunk
		if i == parts-1 {
			end = len(ts)
		}
		served.Add(1)
		w.Write(ts[start:end])
	}))
	defer srv.Close()

	segs := make([]string, parts)
	for i := range segs {
		segs[i] = fmt.Sprintf("%s/seg/%d.ts", srv.URL, i)
	}

	res, err := newTestIngester(3).downloadHLS(context.Background(), segs, "", 0, nil)
	if err != nil {
		t.Fatalf("downloadHLS: %v", err)
	}
	defer os.Remove(res.Path)

	if got := served.Load(); got != parts {
		t.Errorf("fetched %d segments, want %d", got, parts)
	}
	if res.Size <= 0 {
		t.Error("result has no bytes")
	}
	// The digest must describe the file we actually wrote.
	sum, size, err := hashFile(res.Path)
	if err != nil {
		t.Fatalf("hashFile: %v", err)
	}
	if sum != res.SHA || size != res.Size {
		t.Errorf("reported sha/size (%s/%d) != file (%s/%d)", res.SHA, res.Size, sum, size)
	}
	// And it must be a real MP4 — remux, not raw concat.
	head := make([]byte, 12)
	f, err := os.Open(res.Path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if _, err := f.Read(head); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(head), "ftyp") {
		t.Errorf("output is not an MP4 (head %q)", head)
	}
}

func TestDownloadHLSReportsProgressForEverySegment(t *testing.T) {
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("ffmpeg not installed")
	}
	ts := buildTestTS(t)
	const parts = 4
	chunk := len(ts) / parts
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var i int
		fmt.Sscanf(r.URL.Path, "/seg/%d.ts", &i)
		start, end := i*chunk, i*chunk+chunk
		if i == parts-1 {
			end = len(ts)
		}
		w.Write(ts[start:end])
	}))
	defer srv.Close()

	segs := make([]string, parts)
	for i := range segs {
		segs[i] = fmt.Sprintf("%s/seg/%d.ts", srv.URL, i)
	}

	var calls atomic.Int64
	var maxDone atomic.Int64
	res, err := newTestIngester(2).downloadHLS(context.Background(), segs, "", 0, func(done, total int, b int64) {
		calls.Add(1)
		if int64(done) > maxDone.Load() {
			maxDone.Store(int64(done))
		}
		if total != parts {
			t.Errorf("progress total = %d, want %d", total, parts)
		}
	})
	if err != nil {
		t.Fatalf("downloadHLS: %v", err)
	}
	defer os.Remove(res.Path)
	if calls.Load() != parts {
		t.Errorf("progress called %d times, want %d", calls.Load(), parts)
	}
	if maxDone.Load() != parts {
		t.Errorf("progress never reached completion (max %d)", maxDone.Load())
	}
}

func TestDownloadHLSFailsWhenASegmentIsGone(t *testing.T) {
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("ffmpeg not installed")
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/2.ts") {
			w.WriteHeader(http.StatusForbidden) // the 403 TeraBox throws when it throttles
			return
		}
		w.Write([]byte("\x47\x40\x00\x10padding-not-real-ts"))
	}))
	defer srv.Close()

	segs := []string{srv.URL + "/0.ts", srv.URL + "/1.ts", srv.URL + "/2.ts"}
	res, err := newTestIngester(3).downloadHLS(context.Background(), segs, "", 0, nil)
	if err == nil {
		os.Remove(res.Path)
		t.Fatal("expected a failure when a segment 403s")
	}
	if !strings.Contains(err.Error(), "segment") {
		t.Errorf("error should name the segment, got %v", err)
	}
}

func TestDownloadHLSEnforcesByteCap(t *testing.T) {
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("ffmpeg not installed")
	}
	blob := make([]byte, 64<<10)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write(blob)
	}))
	defer srv.Close()

	segs := make([]string, 8)
	for i := range segs {
		segs[i] = fmt.Sprintf("%s/%d.ts", srv.URL, i)
	}
	// Cap well under 8 x 64 KiB.
	res, err := newTestIngester(2).downloadHLS(context.Background(), segs, "", 96<<10, nil)
	if err == nil {
		os.Remove(res.Path)
		t.Fatal("expected the byte cap to abort the pull")
	}
	if !strings.Contains(err.Error(), "cap") {
		t.Errorf("error should mention the cap, got %v", err)
	}
}

func TestHashFileMatchesSHA256(t *testing.T) {
	f, err := os.CreateTemp(t.TempDir(), "hash-*")
	if err != nil {
		t.Fatal(err)
	}
	payload := []byte("bytebox terabox ingest")
	f.Write(payload)
	f.Close()

	sum, size, err := hashFile(f.Name())
	if err != nil {
		t.Fatal(err)
	}
	want := sha256.Sum256(payload)
	if sum != hex.EncodeToString(want[:]) {
		t.Errorf("sha = %s, want %s", sum, hex.EncodeToString(want[:]))
	}
	if size != int64(len(payload)) {
		t.Errorf("size = %d, want %d", size, len(payload))
	}
}

// buildTestTS renders a one-second MPEG-TS clip with ffmpeg so remux tests run
// against a stream the muxer will actually accept.
func buildTestTS(t *testing.T) []byte {
	t.Helper()
	out := t.TempDir() + "/src.ts"
	cmd := exec.Command("ffmpeg", "-y", "-v", "error",
		"-f", "lavfi", "-i", "testsrc=size=128x96:rate=10:duration=1",
		"-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
		"-f", "mpegts", out)
	if b, err := cmd.CombinedOutput(); err != nil {
		t.Skipf("could not build a test TS with ffmpeg: %v (%s)", err, b)
	}
	b, err := os.ReadFile(out)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestPostBodyIsSharedByChannelAndBot(t *testing.T) {
	in := &Ingester{publicWeb: "https://byteboxapp.com"}
	name := "My Clip.mp4"
	f := db.File{Name: name}

	body := in.postBody(f, "tok123")
	if !strings.Contains(body, "https://byteboxapp.com/s/tok123") {
		t.Errorf("body is missing the watch link: %q", body)
	}
	if !strings.Contains(body, "My Clip") {
		t.Errorf("body is missing the title: %q", body)
	}
	if strings.Contains(body, ".mp4") {
		t.Errorf("title should have its extension stripped: %q", body)
	}
	// A trailing slash on the configured base must not double up in the link.
	in2 := &Ingester{publicWeb: "https://byteboxapp.com"}
	if got := in2.postBody(f, "t"); strings.Contains(got, "//s/") {
		t.Errorf("doubled slash in %q", got)
	}
}

func TestJobStale(t *testing.T) {
	old := time.Now().Add(-3 * time.Hour)
	fresh := time.Now().Add(-2 * time.Minute)

	// Terminal states are never stale, however long ago they landed.
	for _, s := range []string{"ready", "failed"} {
		if (Job{Status: s, UpdatedAt: old}).Stale() {
			t.Errorf("%s job should never be stale", s)
		}
	}
	// In-flight states go stale only once no worker could still hold them.
	for _, s := range []string{"queued", "resolving", "downloading", "processing"} {
		if !(Job{Status: s, UpdatedAt: old}).Stale() {
			t.Errorf("%s job untouched for 3h should be stale", s)
		}
		if (Job{Status: s, UpdatedAt: fresh}).Stale() {
			t.Errorf("%s job touched 2m ago should not be stale", s)
		}
	}
}

// Remuxing the same segments twice must yield identical bytes. Without this,
// content dedup misses on re-ingest and the channel gets a duplicate post.
func TestRemuxIsByteReproducible(t *testing.T) {
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("ffmpeg not installed")
	}
	ts := buildTestTS(t)
	const parts = 4
	chunk := len(ts) / parts
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var i int
		fmt.Sscanf(r.URL.Path, "/seg/%d.ts", &i)
		start, end := i*chunk, i*chunk+chunk
		if i == parts-1 {
			end = len(ts)
		}
		w.Write(ts[start:end])
	}))
	defer srv.Close()

	segs := make([]string, parts)
	for i := range segs {
		segs[i] = fmt.Sprintf("%s/seg/%d.ts", srv.URL, i)
	}

	first, err := newTestIngester(3).downloadHLS(context.Background(), segs, "", 0, nil)
	if err != nil {
		t.Fatalf("first pull: %v", err)
	}
	defer os.Remove(first.Path)

	// A second pull a moment later must hash the same, or dedup breaks.
	time.Sleep(1100 * time.Millisecond)
	second, err := newTestIngester(3).downloadHLS(context.Background(), segs, "", 0, nil)
	if err != nil {
		t.Fatalf("second pull: %v", err)
	}
	defer os.Remove(second.Path)

	if first.SHA != second.SHA {
		t.Errorf("remux is not reproducible: %s != %s", first.SHA, second.SHA)
	}
	if first.Size != second.Size {
		t.Errorf("sizes differ: %d != %d", first.Size, second.Size)
	}
}
