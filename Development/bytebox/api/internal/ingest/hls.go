package ingest

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// The fast path. TeraBox throttles the direct download link (`cdn_url`) to about
// 90 KB/s for free accounts and 403s past ~3 concurrent range requests, so a
// large share takes hours. Its in-player HLS ladder is served from a different,
// unthrottled CDN (v*.freeterabox.com); fetching those segments in parallel and
// remuxing them measured 4-34 MB/s against the same files. One 64 MiB share took
// 22.5 min via the direct link and 2.6 s here.
//
// The trade is real and worth stating plainly: free accounts only get
// M3U8_AUTO_480 (720 and 1080 both answer errno 130). Despite the name that
// rendition comes out at 720 on the long side — 1282x720 for landscape, 406x720
// for portrait — which matches what video.go's stream copy targets anyway. What
// it does lose is bitrate: a measured 1102 MiB FHD source arrives as 33 MiB at
// ~737 kbps. Resolution is preserved, fidelity is not. Set INGEST_HLS_DISABLED
// to trade that back for hours of wall-clock on the throttled link.

// hlsDefaultConcurrency is the parallel segment fetch width. 12 measured well;
// the segment CDN showed no throttling or 403s at this level (unlike the
// download CDN, which blocks at 4).
const hlsDefaultConcurrency = 12

// segmentAttempts is the per-segment retry budget. Segment URLs are signed and
// time-limited, so a failure here is usually transient.
const segmentAttempts = 3

// segmentTimeout bounds one segment fetch attempt. Segments are a few seconds of
// video (hundreds of KB); a minute is generous even on the slowest observed
// segment host, and it turns a stalled connection into a fast retry.
const segmentTimeout = 60 * time.Second

// hlsResult is what a completed HLS pull produced.
type hlsResult struct {
	SHA  string
	Size int64
	Path string // remuxed .mp4 on local disk; caller owns deletion
}

// ffmpegAvailable reports whether the remux step can run at all. Checked once so
// a worker without ffmpeg cleanly falls back to the direct download instead of
// failing every job.
var ffmpegAvailable = sync.OnceValue(func() bool {
	_, err := exec.LookPath("ffmpeg")
	return err == nil
})

// downloadHLS fetches every segment concurrently, concatenates them in playlist
// order, and remuxes to a faststart MP4 while hashing the result. progress, when
// non-nil, is called as segments land so callers can surface a live percentage.
//
// maxBytes caps the *downloaded* size (not the source's original size, which is
// much larger than its 480p rendition); exceeding it aborts the pull.
func (in *Ingester) downloadHLS(ctx context.Context, segs []string, referer string, maxBytes int64, progress func(done, total int, bytes int64)) (*hlsResult, error) {
	if len(segs) == 0 {
		return nil, fmt.Errorf("hls: empty playlist")
	}
	if !ffmpegAvailable() {
		return nil, fmt.Errorf("hls: ffmpeg not found")
	}

	dir, err := os.MkdirTemp("", "bytebox-hls-*")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)

	conc := in.hlsConcurrency
	if conc <= 0 {
		conc = hlsDefaultConcurrency
	}
	if conc > len(segs) {
		conc = len(segs)
	}

	var (
		next     atomic.Int64
		done     atomic.Int64
		total    atomic.Int64
		firstErr error
		errOnce  sync.Once
		wg       sync.WaitGroup
	)
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()

	fail := func(e error) {
		errOnce.Do(func() { firstErr = e; cancel() })
	}

	for w := 0; w < conc; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				i := int(next.Add(1)) - 1
				if i >= len(segs) || ctx.Err() != nil {
					return
				}
				n, err := in.fetchSegment(ctx, segs[i], referer, filepath.Join(dir, fmt.Sprintf("%06d.ts", i)))
				if err != nil {
					// A cancelled context means someone else already failed.
					if ctx.Err() == nil {
						fail(fmt.Errorf("hls: segment %d: %w", i, err))
					}
					return
				}
				got := total.Add(n)
				d := int(done.Add(1))
				if maxBytes > 0 && got > maxBytes {
					fail(fmt.Errorf("hls: exceeded %s cap", humanBytes(maxBytes)))
					return
				}
				if progress != nil {
					progress(d, len(segs), got)
				}
			}
		}()
	}
	wg.Wait()
	if firstErr != nil {
		return nil, firstErr
	}

	parts, err := filepath.Glob(filepath.Join(dir, "*.ts"))
	if err != nil {
		return nil, err
	}
	if len(parts) != len(segs) {
		return nil, fmt.Errorf("hls: got %d of %d segments", len(parts), len(segs))
	}
	sort.Strings(parts) // zero-padded names sort into playlist order

	out := filepath.Join(dir, "out.mp4")
	if err := remuxTS(ctx, parts, out); err != nil {
		return nil, err
	}

	// Move off the temp dir before the deferred RemoveAll takes it.
	final, err := os.CreateTemp("", "bytebox-terabox-*.mp4")
	if err != nil {
		return nil, err
	}
	final.Close()
	if err := os.Rename(out, final.Name()); err != nil {
		// Rename fails across filesystems; fall back to a copy.
		if cerr := copyFile(out, final.Name()); cerr != nil {
			os.Remove(final.Name())
			return nil, cerr
		}
	}

	sha, size, err := hashFile(final.Name())
	if err != nil {
		os.Remove(final.Name())
		return nil, err
	}
	return &hlsResult{SHA: sha, Size: size, Path: final.Name()}, nil
}

// fetchSegment downloads one segment to disk, retrying transient failures.
func (in *Ingester) fetchSegment(ctx context.Context, url, referer, dst string) (int64, error) {
	var lastErr error
	for attempt := 0; attempt < segmentAttempts; attempt++ {
		if attempt > 0 {
			select {
			case <-ctx.Done():
				return 0, ctx.Err()
			case <-time.After(time.Duration(attempt) * 500 * time.Millisecond):
			}
		}
		n, err := in.fetchSegmentOnce(ctx, url, referer, dst)
		if err == nil {
			return n, nil
		}
		if ctx.Err() != nil {
			return 0, ctx.Err()
		}
		lastErr = err
	}
	return 0, lastErr
}

func (in *Ingester) fetchSegmentOnce(ctx context.Context, url, referer, dst string) (int64, error) {
	// Bound each attempt. The shared client deliberately has no timeout (the
	// direct-download path streams for up to an hour on one request), but a
	// segment is seconds of video: without this a single hung connect to a slow
	// segment host pins a worker slot until the task timeout an hour later.
	// Whichever segment host a playlist lands on varies, and the slow ones stall
	// rather than fail.
	ctx, cancel := context.WithTimeout(ctx, segmentTimeout)
	defer cancel()

	req, err := newSegmentRequest(ctx, url, referer, in.downloadNdus)
	if err != nil {
		return 0, err
	}
	res, err := in.dl.Do(req)
	if err != nil {
		return 0, err
	}
	defer res.Body.Close()
	if res.StatusCode >= 300 {
		return 0, fmt.Errorf("http %d", res.StatusCode)
	}
	f, err := os.Create(dst)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	n, err := io.Copy(f, res.Body)
	if err != nil {
		return 0, err
	}
	if n == 0 {
		return 0, fmt.Errorf("empty segment")
	}
	return n, nil
}

// remuxTS concatenates MPEG-TS parts and rewrites the container as MP4 without
// re-encoding. The parts are piped in rather than concatenated on disk so a long
// video doesn't need double the space; MPEG-TS is designed for exactly this kind
// of byte-level splicing, and `-c copy` keeps it lossless and near-instant
// (0.6 s for a 9-minute clip when measured).
// The flags after -c copy make the output byte-reproducible: by default ffmpeg
// stamps a creation_time and an encoder tag, so remuxing the same segments twice
// produced two different SHA-256s. That defeated content dedup — re-ingesting a
// share stored a second copy of identical video AND published a second channel
// post, since the post guard keys on blob hash. -bitexact drops the encoder tag
// and timestamps, -map_metadata -1 strips inherited tags.
func remuxTS(ctx context.Context, parts []string, out string) error {
	cmd := exec.CommandContext(ctx, "ffmpeg",
		"-y", "-v", "error",
		"-f", "mpegts", "-i", "pipe:0",
		"-c", "copy", "-movflags", "+faststart",
		"-bitexact", "-map_metadata", "-1",
		out)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	var stderr strings.Builder
	cmd.Stderr = &stderr
	if err := cmd.Start(); err != nil {
		return err
	}

	copyErr := make(chan error, 1)
	go func() {
		defer stdin.Close()
		for _, p := range parts {
			f, err := os.Open(p)
			if err != nil {
				copyErr <- err
				return
			}
			_, err = io.Copy(stdin, f)
			f.Close()
			if err != nil {
				copyErr <- err
				return
			}
		}
		copyErr <- nil
	}()

	waitErr := cmd.Wait()
	// ffmpeg finishing early (e.g. on a malformed stream) makes the writer see
	// EPIPE; report ffmpeg's own error in that case, it is the useful one.
	if cerr := <-copyErr; cerr != nil && waitErr == nil {
		return fmt.Errorf("remux: feeding ffmpeg: %w", cerr)
	}
	if waitErr != nil {
		return fmt.Errorf("remux: ffmpeg: %w (%s)", waitErr, strings.TrimSpace(stderr.String()))
	}
	fi, err := os.Stat(out)
	if err != nil {
		return fmt.Errorf("remux: no output: %w", err)
	}
	if fi.Size() == 0 {
		return fmt.Errorf("remux: ffmpeg produced an empty file")
	}
	return nil
}

// hashFile streams a file through SHA-256, returning the digest and byte count.
func hashFile(path string) (string, int64, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", 0, err
	}
	defer f.Close()
	h := sha256.New()
	n, err := io.Copy(h, f)
	if err != nil {
		return "", 0, err
	}
	return hex.EncodeToString(h.Sum(nil)), n, nil
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	defer out.Close()
	if _, err := io.Copy(out, in); err != nil {
		return err
	}
	return out.Sync()
}

// mp4Name rewrites a source filename to the .mp4 the remux actually produces.
func mp4Name(name string) string {
	ext := filepath.Ext(name)
	if strings.EqualFold(ext, ".mp4") {
		return name
	}
	return strings.TrimSuffix(name, ext) + ".mp4"
}
