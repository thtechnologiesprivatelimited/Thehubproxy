// Package ingest implements the TeraBox -> ByteBox converter: an asynq worker
// job that resolves a TeraBox share to a signed CDN URL (via a self-hosted
// resolver), streams the bytes into R2 under the fixed system account with
// content + source dedup, reuses the existing transcode + share machinery, and
// notifies the Telegram user with a bytebox watch link.
package ingest

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/hibiken/asynq"

	"github.com/netsphereofficial-jpg/bytebox-api/internal/blobstore"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/store"
	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/video"
)

// TypeIngestTerabox is the asynq task type for a TeraBox ingest job.
const TypeIngestTerabox = "ingest:terabox"

const downloadUA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
	"(KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36"

// Payload is the asynq task payload: just the job id (all state lives in the DB).
type Payload struct {
	JobID uuid.UUID `json:"job_id"`
}

// NewIngestTask builds the task enqueued by the internal ingest endpoint. Ingest
// is IO-bound (a long remote download) so it rides its own queue, away from the
// CPU-bound transcode work.
func NewIngestTask(jobID uuid.UUID) (*asynq.Task, error) {
	b, err := json.Marshal(Payload{JobID: jobID})
	if err != nil {
		return nil, err
	}
	return asynq.NewTask(TypeIngestTerabox, b,
		asynq.Queue("ingest"),
		asynq.MaxRetry(4),           // network-flaky remote; more than transcode's 2
		asynq.Timeout(60*time.Minute), // multi-GB pulls
	), nil
}

// Config carries the ingest worker's runtime settings.
type Config struct {
	ResolverURL    string
	ResolverSecret string
	TelegramToken  string
	PublicWebURL   string
	MaxBytes       int64
	// ChannelID, when set, makes every ingested video auto-post to that channel
	// with a short preview clip + a link to the full video. ChannelAuthorID is
	// the author_id stamped on the post (the channel owner). PreviewSeconds is
	// the in-channel preview length.
	ChannelID       string
	ChannelAuthorID string
	PreviewSeconds  int
	// DownloadNdus is the free-account ndus cookie sent (with a TeraBox Referer)
	// when streaming the resolved CDN URL — some TeraBox CDN links 403 without the
	// originating session's cookie. Empty = send only the browser User-Agent.
	DownloadNdus string
	// HLSDisabled turns off the fast streaming-segment path, forcing every ingest
	// through the original-quality direct link. That link is throttled to roughly
	// 90 KB/s, so this trades hours of wall-clock for source resolution — only
	// worth it if 480p renditions become unacceptable. See hls.go.
	HLSDisabled bool
	// HLSConcurrency is the parallel segment fetch width (default 12).
	HLSConcurrency int
}

// ChannelNotifier fans a new channel post out to subscribers (durable + push).
// Satisfied by *notify.Dispatcher; kept as an interface here so the ingest
// package doesn't import notify. nil is fine — fan-out is simply skipped.
// deepLink is the push's tap target — the public watch URL, which the shipped
// app opens straight into the player.
type ChannelNotifier interface {
	NotifyChannelPost(ctx context.Context, channelID, postID uuid.UUID, authorID *uuid.UUID, body, deepLink string)
}

// Ingester processes TeraBox ingest jobs.
type Ingester struct {
	st              *store.Store
	blobs           blobstore.Store
	tasks           *asynq.Client
	resolver        *resolverClient
	tg              *telegramNotifier
	jobs            *Repo
	dl              *http.Client
	publicWeb       string
	maxBytes        int64
	channelID       uuid.UUID  // zero = channel auto-post disabled
	channelAuthorID *uuid.UUID // author_id for the auto-post (nil = anonymous)
	previewSeconds  int
	downloadNdus    string          // ndus cookie for the CDN byte fetch (may be "")
	hlsDisabled     bool            // force the slow original-quality path
	hlsConcurrency  int             // parallel segment fetches
	notifier        ChannelNotifier // nil = no subscriber fan-out
	log             *slog.Logger
}

// NewIngester wires an Ingester for the worker process. notifier may be nil.
func NewIngester(st *store.Store, blobs blobstore.Store, tasks *asynq.Client, cfg Config, notifier ChannelNotifier, log *slog.Logger) *Ingester {
	if cfg.MaxBytes <= 0 {
		cfg.MaxBytes = 5 << 30 // 5 GiB default cap
	}
	if cfg.PreviewSeconds <= 0 {
		cfg.PreviewSeconds = 3
	}
	in := &Ingester{
		st:             st,
		blobs:          blobs,
		tasks:          tasks,
		resolver:       newResolverClient(cfg.ResolverURL, cfg.ResolverSecret),
		tg:             newTelegramNotifier(cfg.TelegramToken),
		jobs:           NewRepo(st.Pool),
		dl:             &http.Client{}, // no client timeout: the asynq task Timeout + ctx bound it
		publicWeb:      strings.TrimRight(cfg.PublicWebURL, "/"),
		maxBytes:       cfg.MaxBytes,
		previewSeconds: cfg.PreviewSeconds,
		downloadNdus:   strings.TrimSpace(cfg.DownloadNdus),
		hlsDisabled:    cfg.HLSDisabled,
		hlsConcurrency: cfg.HLSConcurrency,
		notifier:       notifier,
		log:            log,
	}
	if id, err := uuid.Parse(strings.TrimSpace(cfg.ChannelID)); err == nil {
		in.channelID = id
	}
	if aid, err := uuid.Parse(strings.TrimSpace(cfg.ChannelAuthorID)); err == nil {
		in.channelAuthorID = &aid
	}
	return in
}

// Handle runs one ingest job end to end. Returning an error asks asynq to retry;
// returning nil is terminal (success OR a permanent failure already recorded).
func (in *Ingester) Handle(ctx context.Context, task *asynq.Task) error {
	var p Payload
	if err := json.Unmarshal(task.Payload(), &p); err != nil {
		return nil // unparseable — drop
	}
	log := in.log.With("job_id", p.JobID)

	job, err := in.jobs.Get(ctx, p.JobID)
	if err != nil {
		log.Warn("ingest job gone", "err", err)
		return nil
	}
	if job.Status == "ready" {
		return nil // already finished (a retry after the final DB write)
	}

	fail := func(code, userMsg string) error {
		_ = in.jobs.SetFailed(ctx, job.ID, code)
		_ = in.tg.Notify(ctx, deref(job.TgChatID), job.TgMsgID, "❌ "+userMsg)
		log.Warn("ingest failed (terminal)", "code", code)
		return nil
	}
	// retry asks asynq for another attempt, but only while attempts remain. On the
	// LAST one it records the failure and tells the user instead: asynq's own
	// exhaustion just archives the task, which used to strand the row in
	// 'downloading' forever and leave the user watching a message that never
	// changed. Two such jobs sat stuck for four hours before this existed.
	retry := func(cause error, code, userMsg string) error {
		if isLastAttempt(ctx) {
			log.Warn("ingest giving up (retries exhausted)", "code", code, "err", cause)
			return fail(code, userMsg)
		}
		return cause
	}

	// 1 · Resolve the share to a signed CDN URL + metadata.
	_ = in.jobs.SetStatus(ctx, job.ID, "resolving")
	r, err := in.resolver.Resolve(ctx, job.SourceURL)
	if err != nil {
		log.Warn("resolver transport error (retry)", "err", err)
		return retry(err, "resolver_unreachable", "Couldn't reach the TeraBox resolver. Please try again later.")
	}
	if !r.OK || (r.CDNURL == "" && !hasHLS(r)) {
		if retriable(r.Error) {
			return retry(fmt.Errorf("resolver: %s", r.Error), r.Error, userReason(r.Error))
		}
		return fail(r.Error, userReason(r.Error))
	}

	name := safeName(r.Name)
	kind := kindFromName(name)
	dedupKey := sourceKey(r, job)
	useHLS := !in.hlsDisabled && kind == "video" && hasHLS(r) && ffmpegAvailable()
	if useHLS {
		// The remux always emits MP4 regardless of the source container.
		name = mp4Name(name)
	}

	// 2 · Size cap, against the source size. Skipped while we intend to take the
	// HLS path, where the 480p rendition is a fraction of the source and the cap
	// is applied to bytes actually downloaded instead (see downloadHLS). It is
	// re-checked below if the HLS attempt falls back to the direct link.
	overCap := in.maxBytes > 0 && r.Size > in.maxBytes
	tooLarge := func() error {
		return fail("too_large", fmt.Sprintf("That file is %s, over the %s limit.",
			humanBytes(r.Size), humanBytes(in.maxBytes)))
	}
	if !useHLS && overCap {
		return tooLarge()
	}

	// 3 · Source dedup — a known TeraBox file skips the download entirely.
	if sha, _, ok, derr := in.jobs.LookupDedup(ctx, dedupKey); derr == nil && ok {
		if f, ferr := in.linkExistingBlob(ctx, sha, name, kind); ferr == nil {
			log.Info("source dedup hit — download skipped", "sha", sha)
			return in.finish(ctx, job, f, log)
		} else {
			log.Warn("dedup relink failed; downloading", "err", ferr)
		}
	}

	// 4 · Fetch the bytes. Prefer the unthrottled HLS ladder; the direct link is
	// the fallback and is ~50x slower.
	_ = in.jobs.SetStatus(ctx, job.ID, "downloading")
	var (
		sha     string
		size    int64
		tmpPath string
	)
	if useHLS {
		started := time.Now()
		res, herr := in.downloadHLS(ctx, r.HLS.Segments, r.Referer, in.maxBytes, in.progressReporter(ctx, job))
		if herr == nil {
			sha, size, tmpPath = res.SHA, res.Size, res.Path
			log.Info("hls download complete", "quality", r.HLS.Type, "segments", len(r.HLS.Segments),
				"bytes", size, "secs", time.Since(started).Seconds())
		} else {
			log.Warn("hls path failed; falling back to direct download", "err", herr)
			useHLS = false
			name = safeName(r.Name)
		}
	}
	if tmpPath == "" {
		if r.CDNURL == "" {
			return fail("no_download_url", "Couldn't fetch that TeraBox link. Please try again later.")
		}
		// The cap was waived above on the assumption we'd pull the small HLS
		// rendition. We're now taking the full-size link, so it applies again.
		if overCap {
			return tooLarge()
		}
		_ = in.tg.Notify(ctx, deref(job.TgChatID), job.TgMsgID,
			"⏬ Downloading at original quality — this one is slow, hang tight.")
		sha, size, tmpPath, err = in.download(ctx, r.CDNURL)
		if tmpPath != "" {
			defer os.Remove(tmpPath)
		}
		if err != nil {
			log.Warn("download error (retry)", "err", err)
			return retry(err, "download_failed", "The download kept dropping. Please try that link again.")
		}
	} else {
		defer os.Remove(tmpPath)
	}

	// 5 · Content dedup, then store.
	if _, gerr := in.st.Q.GetBlob(ctx, sha); gerr == nil {
		_ = in.st.Q.IncrementBlobRefcount(ctx, sha)
	} else if err := in.putBlob(ctx, sha, size, name, tmpPath); err != nil {
		log.Warn("store blob error (retry)", "err", err)
		return retry(err, "storage_failed", "Couldn't save your video. Please try again.")
	}

	// 6 · Commit the file row (charges bytes + auto-enqueues transcode for video).
	f, err := in.commit(ctx, name, sha, size, kind)
	if err != nil {
		return fail("db_error", "Something went wrong saving your video. Try again.")
	}

	// 7 · Record source dedup so the same TeraBox file never re-downloads.
	_ = in.jobs.PutDedup(ctx, dedupKey, sha, f.ID)

	return in.finish(ctx, job, f, log)
}

// progressReporter returns a callback that edits the user's Telegram message with
// a live percentage. Telegram rate-limits edits, so it throttles to one update
// per progressInterval and never blocks the download: a slow or failed edit is
// dropped rather than waited on.
func (in *Ingester) progressReporter(ctx context.Context, job Job) func(done, total int, bytes int64) {
	chatID := deref(job.TgChatID)
	if in.tg == nil || chatID == 0 {
		return nil
	}
	var mu sync.Mutex
	last := time.Now()
	return func(done, total int, bytes int64) {
		if done != total {
			mu.Lock()
			if time.Since(last) < progressInterval {
				mu.Unlock()
				return
			}
			last = time.Now()
			mu.Unlock()
		}
		pct := done * 100 / total
		text := fmt.Sprintf("⏬ Downloading… %d%%  (%s)", pct, humanBytes(bytes))
		go func() {
			nctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
			defer cancel()
			_ = in.tg.Notify(nctx, chatID, job.TgMsgID, text)
		}()
	}
}

// progressInterval bounds how often the user's message is edited. Telegram
// throttles editMessageText per chat; a few seconds keeps it responsive without
// tripping 429s.
const progressInterval = 3 * time.Second

// hasHLS reports whether a resolve produced a usable streaming ladder.
func hasHLS(r *Resolved) bool {
	return r != nil && r.HLS != nil && len(r.HLS.Segments) > 0
}

// isLastAttempt reports whether asynq has no retries left for this task, so the
// handler should record a terminal failure rather than return an error that
// silently archives the job.
func isLastAttempt(ctx context.Context) bool {
	n, nok := asynq.GetRetryCount(ctx)
	max, mok := asynq.GetMaxRetry(ctx)
	if !nok || !mok {
		return false // not running under asynq (tests) — let the caller retry
	}
	return n >= max
}

// finish mints a share for the file, marks the job ready, and returns the link.
func (in *Ingester) finish(ctx context.Context, job Job, f db.File, log *slog.Logger) error {
	token := shareToken(16)
	if _, err := in.st.Q.CreateShare(ctx, db.CreateShareParams{
		OwnerID:    SystemUserID,
		FileID:     &f.ID,
		Permission: "view",
		Token:      token,
	}); err != nil {
		_ = in.jobs.SetFailed(ctx, job.ID, "share_error")
		_ = in.tg.Notify(ctx, deref(job.TgChatID), job.TgMsgID, "❌ Saved your video but couldn't make a link. Try again.")
		log.Warn("share creation failed", "err", err)
		return nil
	}
	_ = in.jobs.SetReady(ctx, job.ID, f.ID, token)
	posted := in.postToChannel(ctx, f, token, log)

	// The user gets back exactly the post the channel got, so what they see in
	// the bot and what subscribers see are the same thing — plus a line telling
	// them it went out.
	msg := in.postBody(f, token)
	if posted {
		msg += "\n\n✅ Posted to the channel."
	}
	_ = in.tg.Notify(ctx, deref(job.TgChatID), job.TgMsgID, msg)

	log.Info("ingest ready", "file_id", f.ID, "token", token, "channel_posted", posted)
	return nil
}

// postBody is the caption shown in both places: the channel post and the bot's
// reply. Single source so the two can never drift.
func (in *Ingester) postBody(f db.File, token string) string {
	title := strings.TrimSuffix(f.Name, filepath.Ext(f.Name))
	return "🎬 " + title + "\n\n▶️ Watch the full video:\n" + in.publicWeb + "/s/" + token
}

// postToChannel auto-publishes an ingested video to the configured channel: the
// post's attachment is the video (the feed shows a short looping preview served
// by the poster endpoint; tapping streams the full clip) and the body links to
// the full video via the share token. No-op unless a channel is configured and
// the file is a video. Idempotent per (channel, file) so a re-ingested / deduped
// video is never posted twice. Best-effort: a failure here never fails the job —
// the user already has their share link. Reports whether a post was created.
func (in *Ingester) postToChannel(ctx context.Context, f db.File, token string, log *slog.Logger) bool {
	if in.channelID == uuid.Nil || f.Kind != "video" || f.BlobSha256 == nil {
		return false
	}
	if posted, err := in.jobs.ChannelHasPostForBlob(ctx, in.channelID, *f.BlobSha256); err != nil {
		log.Warn("channel dedupe check failed; skipping auto-post", "err", err)
		return false
	} else if posted {
		return false
	}

	body := in.postBody(f, token)

	// Hoisted out of the tx closure so the fan-out can name the post it is about
	// and attach that post's thumbnail to the push.
	var postID uuid.UUID
	err := in.st.WithTx(ctx, func(q *db.Queries) error {
		seq, e := q.NextChannelSeq(ctx, in.channelID)
		if e != nil {
			return e
		}
		post, e := q.CreateChannelPost(ctx, db.CreateChannelPostParams{
			ChannelID: in.channelID,
			AuthorID:  in.channelAuthorID,
			Seq:       seq,
			Body:      body,
			FileID:    &f.ID,
			Kind:      "text",
		})
		if e != nil {
			return e
		}
		postID = post.ID
		return q.AddChannelPostAttachment(ctx, db.AddChannelPostAttachmentParams{
			PostID: post.ID, FileID: f.ID, Position: 0,
		})
	})
	if err != nil {
		log.Warn("channel auto-post failed", "err", err, "channel", in.channelID)
		return false
	}
	if in.notifier != nil {
		in.notifier.NotifyChannelPost(ctx, in.channelID, postID, in.channelAuthorID, body,
			in.publicWeb+"/s/"+token)
	}
	log.Info("auto-posted to channel", "channel", in.channelID, "file_id", f.ID)
	return true
}

// linkExistingBlob refcounts an already-stored blob and creates a fresh file row
// for the system account (no download needed). The size comes from the blob, not
// from the resolver: over the HLS path the bytes we stored are a 480p rendition
// far smaller than the TeraBox source, so trusting the reported source size here
// would mislabel the file and overcharge the account's quota.
func (in *Ingester) linkExistingBlob(ctx context.Context, sha, name, kind string) (db.File, error) {
	blob, err := in.st.Q.GetBlob(ctx, sha)
	if err != nil {
		return db.File{}, err // blob was GC'd since the dedup row was written
	}
	_ = in.st.Q.IncrementBlobRefcount(ctx, sha)
	return in.commit(ctx, name, sha, blob.SizeBytes, kind)
}

// commit creates the logical file row, charges logical bytes, and enqueues the
// transcode for videos — the same tail as the app's upload path.
func (in *Ingester) commit(ctx context.Context, name, sha string, size int64, kind string) (db.File, error) {
	status := "ready"
	if kind == "video" {
		status = "processing"
	}
	f, err := in.st.Q.CreateFile(ctx, db.CreateFileParams{
		OwnerID:    SystemUserID,
		FolderID:   nil,
		Name:       name,
		BlobSha256: &sha,
		SizeBytes:  size,
		Kind:       kind,
		Status:     status,
	})
	if err != nil {
		return db.File{}, err
	}
	_ = in.st.Q.AddUsedBytes(ctx, db.AddUsedBytesParams{ID: SystemUserID, UsedBytes: size})
	if kind == "video" && in.tasks != nil {
		if t, terr := video.NewTranscodeTask(f.ID); terr == nil {
			_, _ = in.tasks.Enqueue(t)
		}
	}
	return f, nil
}

// putBlob uploads the downloaded temp file to R2 under blobs/<sha> and records it.
func (in *Ingester) putBlob(ctx context.Context, sha string, size int64, name, tmpPath string) error {
	f, err := os.Open(tmpPath)
	if err != nil {
		return err
	}
	defer f.Close()
	key := "blobs/" + sha
	if _, err := in.blobs.Put(ctx, key, f, size); err != nil {
		return err
	}
	_, err = in.st.Q.CreateBlob(ctx, db.CreateBlobParams{
		Sha256:         sha,
		SizeBytes:      size,
		ObjectKey:      key,
		StorageBackend: in.blobs.Backend(),
		Mime:           mimeOf(name),
	})
	return err
}

// download streams url to a temp file, computing its SHA-256 during the copy.
func (in *Ingester) download(ctx context.Context, url string) (sha string, size int64, tmpPath string, err error) {
	tmp, err := os.CreateTemp("", "bytebox-terabox-*")
	if err != nil {
		return "", 0, "", err
	}
	tmpPath = tmp.Name()
	defer tmp.Close()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return "", 0, tmpPath, err
	}
	applyTeraboxHeaders(req, "https://www.terabox.app/", in.downloadNdus)

	res, err := in.dl.Do(req)
	if err != nil {
		return "", 0, tmpPath, err
	}
	defer res.Body.Close()
	if res.StatusCode >= 300 {
		return "", 0, tmpPath, fmt.Errorf("download: cdn returned http %d", res.StatusCode)
	}

	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(tmp, h), res.Body)
	if err != nil {
		return "", 0, tmpPath, err
	}
	return hex.EncodeToString(h.Sum(nil)), n, tmpPath, nil
}

// applyTeraboxHeaders sets the browser-shaped headers TeraBox's CDNs expect.
// Both the throttled download host and the streaming segment hosts can 403
// without the originating session's cookie and a TeraBox referer; the headers
// are harmless on any other host.
func applyTeraboxHeaders(req *http.Request, referer, ndus string) {
	req.Header.Set("User-Agent", downloadUA)
	req.Header.Set("Accept", "*/*")
	if !strings.Contains(req.URL.Host, "tera") {
		return
	}
	if ndus != "" {
		req.Header.Set("Cookie", "ndus="+ndus)
	}
	if referer == "" {
		referer = "https://www.terabox.app/"
	}
	req.Header.Set("Referer", referer)
}

// newSegmentRequest builds a GET for one HLS segment with those headers applied.
func newSegmentRequest(ctx context.Context, url, referer, ndus string) (*http.Request, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	applyTeraboxHeaders(req, referer, ndus)
	return req, nil
}

// ── pure helpers ────────────────────────────────────────────────────────────

func deref(p *int64) int64 {
	if p == nil {
		return 0
	}
	return *p
}

// retriable reports whether a resolver error code is worth an asynq retry
// (transient / cookie-rotatable) versus a permanent failure.
func retriable(code string) bool {
	switch code {
	case "jstoken_expired", "verify_required", "domain_switch",
		"resolver_http_500", "resolver_http_502", "resolver_http_503", "resolver_http_504":
		return true
	default:
		return false
	}
}

// userReason maps a resolver error code to a message the Telegram user sees.
func userReason(code string) string {
	switch code {
	case "region_locked":
		return "This TeraBox file isn't available in the server's region."
	case "wrong_password":
		return "This share is password-protected. Password shares aren't supported yet."
	case "no_files", "empty_share":
		return "That share has no downloadable file."
	case "bad_host", "bad_link":
		return "That doesn't look like a TeraBox share link."
	case "verify_required":
		return "TeraBox is rate-limiting right now. Please try again in a bit."
	default:
		return "Couldn't fetch that TeraBox link. Please try again later."
	}
}

// sourceKey is the dedup key for a TeraBox file: its md5 when present, else a
// stable surl:fs_id:size composite.
func sourceKey(r *Resolved, job Job) string {
	if r.Md5 != "" {
		return "md5:" + strings.ToLower(r.Md5)
	}
	fs := r.FsID
	if fs == "" && job.FsID != nil {
		fs = *job.FsID
	}
	return fmt.Sprintf("surl:%s:%s:%d", job.Surl, fs, r.Size)
}

var validKinds = map[string]bool{"video": true, "image": true, "doc": true, "audio": true, "archive": true, "other": true}

// kindFromName maps a filename to the files.kind enum (CHECK-constrained set).
func kindFromName(name string) string {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v", ".3gp", ".flv", ".ts":
		return "video"
	case ".jpg", ".jpeg", ".png", ".gif", ".heic", ".heif", ".webp", ".bmp", ".tiff":
		return "image"
	case ".mp3", ".m4a", ".wav", ".aac", ".flac", ".ogg":
		return "audio"
	case ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".txt", ".md", ".csv":
		return "doc"
	case ".zip", ".rar", ".7z", ".tar", ".gz":
		return "archive"
	default:
		return "other"
	}
}

func mimeOf(name string) string {
	if m := mime.TypeByExtension(filepath.Ext(name)); m != "" {
		return m
	}
	return "application/octet-stream"
}

// safeName strips path separators and control chars from a remote filename.
func safeName(name string) string {
	name = filepath.Base(strings.TrimSpace(name))
	name = strings.Map(func(r rune) rune {
		if r < 0x20 || r == '/' || r == '\\' {
			return '_'
		}
		return r
	}, name)
	if name == "" || name == "." || name == ".." {
		return "video.mp4"
	}
	return name
}

func shareToken(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

func humanBytes(n int64) string {
	const unit = 1024
	if n < unit {
		return fmt.Sprintf("%d B", n)
	}
	div, exp := int64(unit), 0
	for m := n / unit; m >= unit; m /= unit {
		div *= unit
		exp++
	}
	return fmt.Sprintf("%.1f %cB", float64(n)/float64(div), "KMGTPE"[exp])
}
