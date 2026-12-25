// Package video runs the ffmpeg transcode pipeline off the request path: for
// each uploaded video it produces a poster thumbnail, a short teaser clip (for
// the public share wall), and a web-friendly 720p stream copy, stores them in
// object storage, and records the keys on the file.
package video

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/hibiken/asynq"

	"github.com/netsphereofficial-jpg/bytebox-api/internal/blobstore"
	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/store"
)

const TypeTranscode = "video:transcode"

// defaultTeaserSeconds is the fallback length of the public preview clip when
// PREVIEW_SECONDS isn't configured. Kept in step with config.PreviewSeconds so
// the teaser asset is exactly as long as the preview the share page advertises.
const defaultTeaserSeconds = 10

// previewClipSeconds is the length of the looping animated preview generated for
// ingested (system-owned) videos — the short clip the channel feed autoplays in
// place of a still thumbnail before you open the full video.
const previewClipSeconds = 3

// systemUserID mirrors ingest.SystemUserID. Duplicated here (not imported) to
// avoid an import cycle — the ingest package already imports this one. Only
// videos owned by this account get the animated channel preview.
var systemUserID = uuid.MustParse("00000000-0000-0000-0000-0000000b0b00")

// Videos longer than this skip the 720p stream re-encode — it can't finish
// inside the task deadline, and the original remains playable via the content
// endpoint. Poster + teaser are still produced.
const maxStreamDuration = 2 * 60 * 60 // seconds

type TranscodePayload struct {
	FileID uuid.UUID `json:"file_id"`
}

// NewTranscodeTask builds the asynq task enqueued when a video is uploaded.
func NewTranscodeTask(fileID uuid.UUID) (*asynq.Task, error) {
	b, err := json.Marshal(TranscodePayload{FileID: fileID})
	if err != nil {
		return nil, err
	}
	return asynq.NewTask(TypeTranscode, b,
		asynq.Queue("default"),
		asynq.MaxRetry(2),
		// 45min (was 20): a feature-length video's full 720p re-encode runs at
		// roughly 8x realtime, so a ~3h source needed ~21min and was SIGKILLed by
		// the old 20min deadline mid-encode.
		asynq.Timeout(45*time.Minute),
	), nil
}

type Transcoder struct {
	st            *store.Store
	blobs         blobstore.Store
	log           *slog.Logger
	teaserSeconds int
}

// NewTranscoder builds the worker. previewSeconds (config PREVIEW_SECONDS) sets
// the length of the public teaser clip; <=0 falls back to the default.
func NewTranscoder(st *store.Store, blobs blobstore.Store, log *slog.Logger, previewSeconds int) *Transcoder {
	if previewSeconds <= 0 {
		previewSeconds = defaultTeaserSeconds
	}
	return &Transcoder{st: st, blobs: blobs, log: log, teaserSeconds: previewSeconds}
}

// Handle processes one transcode task. On any failure it still marks the file
// ready (without derived assets) so it never gets stuck "processing" — the
// original is always playable/downloadable via the content endpoint.
func (t *Transcoder) Handle(ctx context.Context, task *asynq.Task) error {
	var p TranscodePayload
	if err := json.Unmarshal(task.Payload(), &p); err != nil {
		return nil // unparseable — drop
	}
	log := t.log.With("file_id", p.FileID)

	file, err := t.st.Q.GetFileByID(ctx, p.FileID)
	if err != nil {
		return nil // file gone (deleted) — nothing to do
	}
	if file.BlobSha256 == nil {
		return nil
	}
	blob, err := t.st.Q.GetBlob(ctx, *file.BlobSha256)
	if err != nil {
		return nil
	}

	if err := t.transcode(ctx, file.ID, blob.ObjectKey, file.OwnerID == systemUserID); err != nil {
		log.Warn("transcode failed; marking ready without assets", "err", err)
		_ = t.st.Q.SetVideoAssets(ctx, db.SetVideoAssetsParams{ID: file.ID})
		return nil
	}
	return nil
}

func (t *Transcoder) transcode(ctx context.Context, fileID uuid.UUID, objectKey string, animatedPreview bool) error {
	dir, err := os.MkdirTemp("", "bytebox-tx-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)

	// Download the original from object storage.
	in := filepath.Join(dir, "in")
	if err := t.download(ctx, objectKey, in); err != nil {
		return fmt.Errorf("download: %w", err)
	}

	poster := filepath.Join(dir, "poster.jpg")
	teaser := filepath.Join(dir, "teaser.mp4")
	stream := filepath.Join(dir, "stream.mp4")
	duration := ffprobeDuration(ctx, in)
	log := t.log.With("file_id", fileID)

	// Each derived asset is produced and recorded INDEPENDENTLY (best effort).
	// This used to be all-or-nothing: a long/4K video whose full-length stream
	// re-encode blew the task deadline discarded the poster that had already been
	// generated, leaving the video with a permanently blank thumbnail. A cheap
	// asset must never be lost because an expensive one failed.
	var posterKey, teaserKey, streamKey *string

	// Poster — the cheapest and most important asset (the chat/channel thumbnail).
	if err := makePoster(ctx, in, poster, duration); err != nil {
		log.Warn("poster failed", "err", err)
	} else if key, err := t.put(ctx, poster, fileID, "poster.jpg"); err != nil {
		log.Warn("poster upload failed", "err", err)
	} else {
		posterKey = key
	}

	// Teaser: first N seconds, 720p, no audio, faststart.
	if err := run(ctx, "ffmpeg", "-y", "-i", in, "-t", strconv.Itoa(t.teaserSeconds), "-an",
		"-vf", "scale=-2:720", "-c:v", "libx264", "-preset", "veryfast", "-crf", "28",
		"-movflags", "+faststart", teaser); err != nil {
		log.Warn("teaser failed", "err", err)
	} else if key, err := t.put(ctx, teaser, fileID, "teaser.mp4"); err != nil {
		log.Warn("teaser upload failed", "err", err)
	} else {
		teaserKey = key
	}

	// Stream copy: 720p h264/aac, faststart — broadly playable. Skipped beyond
	// [maxStreamDuration]: a full re-encode of a multi-hour source can't finish
	// inside the task deadline, and the original stays playable either way
	// (handleFileStream falls back to the blob when stream_key is null), so
	// there's nothing to gain from burning the whole budget to get killed.
	switch {
	case duration > maxStreamDuration:
		log.Info("skipping stream transcode: video too long", "duration_s", duration)
	default:
		if err := run(ctx, "ffmpeg", "-y", "-i", in, "-vf", "scale=-2:720",
			"-c:v", "libx264", "-preset", "veryfast", "-crf", "24",
			"-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", stream); err != nil {
			log.Warn("stream failed", "err", err)
		} else if key, err := t.put(ctx, stream, fileID, "stream.mp4"); err != nil {
			log.Warn("stream upload failed", "err", err)
		} else {
			streamKey = key
		}
	}

	// Animated looping preview (ingested / system-owned videos only): a short
	// muted clip the channel feed autoplays in place of the still thumbnail — the
	// few-second taste shown before you open the full video. Best-effort: on any
	// failure the feed simply falls back to poster.jpg. Deterministic object key
	// (media/<id>/preview.webp), so no schema column — the poster endpoint serves
	// it when present.
	if animatedPreview {
		preview := filepath.Join(dir, "preview.webp")
		if err := run(ctx, "ffmpeg", "-y", "-i", in, "-t", strconv.Itoa(previewClipSeconds), "-an",
			"-vf", "fps=12,scale=480:-2:flags=lanczos", "-loop", "0",
			"-c:v", "libwebp", "-lossless", "0", "-q:v", "60", preview); err != nil {
			log.Warn("preview.webp generation failed; feed will use still poster", "err", err)
		} else if _, err := t.put(ctx, preview, fileID, "preview.webp"); err != nil {
			log.Warn("preview.webp upload failed", "err", err)
		}
	}

	return t.st.Q.SetVideoAssets(ctx, db.SetVideoAssetsParams{
		ID:        fileID,
		PosterKey: posterKey,
		TeaserKey: teaserKey,
		StreamKey: streamKey,
		DurationS: duration,
	})
}

// put uploads one derived asset and returns its object key.
func (t *Transcoder) put(ctx context.Context, path string, fileID uuid.UUID, name string) (*string, error) {
	key := "media/" + fileID.String() + "/" + name
	if err := t.upload(ctx, path, key); err != nil {
		return nil, err
	}
	return &key, nil
}

// makePoster grabs a single frame at ~1s. ffmpeg can exit 0 WITHOUT writing a
// file when the seek lands past the end (or no decodable frame is there), which
// previously surfaced only as a confusing "no such file or directory" at upload
// time and failed the whole task — so the output is verified and retried from
// the very first frame before giving up.
func makePoster(ctx context.Context, in, out string, duration float64) error {
	ss := "1"
	if duration > 0 && duration < 1.5 {
		ss = "0"
	}
	err := run(ctx, "ffmpeg", "-y", "-ss", ss, "-i", in, "-frames:v", "1", "-vf", "scale=640:-2", "-q:v", "3", out)
	if err == nil && hasBytes(out) {
		return nil
	}
	_ = os.Remove(out)
	// Fall back to the first frame, no seek.
	if err2 := run(ctx, "ffmpeg", "-y", "-i", in, "-frames:v", "1", "-vf", "scale=640:-2", "-q:v", "3", out); err2 != nil {
		return err2
	}
	if !hasBytes(out) {
		return fmt.Errorf("ffmpeg produced no poster")
	}
	return nil
}

func hasBytes(path string) bool {
	fi, err := os.Stat(path)
	return err == nil && fi.Size() > 0
}

func (t *Transcoder) download(ctx context.Context, key, dst string) error {
	rsc, _, err := t.blobs.Open(ctx, key)
	if err != nil {
		return err
	}
	defer rsc.Close()
	f, err := os.Create(dst)
	if err != nil {
		return err
	}
	defer f.Close()
	_, err = io.Copy(f, rsc)
	return err
}

func (t *Transcoder) upload(ctx context.Context, path, key string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return err
	}
	_, err = t.blobs.Put(ctx, key, f, st.Size())
	return err
}

func ffprobeDuration(ctx context.Context, in string) float64 {
	out, err := exec.CommandContext(ctx, "ffprobe", "-v", "error",
		"-show_entries", "format=duration", "-of", "default=nw=1:nk=1", in).Output()
	if err != nil {
		return 0
	}
	v, _ := strconv.ParseFloat(strings.TrimSpace(string(out)), 64)
	return v
}

func run(ctx context.Context, name string, args ...string) error {
	cmd := exec.CommandContext(ctx, name, args...)
	if out, err := cmd.CombinedOutput(); err != nil {
		tail := string(out)
		if len(tail) > 500 {
			tail = tail[len(tail)-500:]
		}
		return fmt.Errorf("%s: %v: %s", name, err, tail)
	}
	return nil
}
