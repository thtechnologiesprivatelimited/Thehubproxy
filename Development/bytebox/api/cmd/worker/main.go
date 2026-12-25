// Worker consumes async tasks — currently the video transcode pipeline
// (ffmpeg → poster + teaser + 720p stream → object storage).
package main

import (
	"context"
	"log/slog"
	"os"
	"os/signal"
	"strings"
	"syscall"

	"github.com/hibiken/asynq"

	"github.com/netsphereofficial-jpg/bytebox-api/internal/blobstore"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/config"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/ingest"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/notify"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/obs"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/push"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/retention"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/store"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/video"
)

// firstCSV returns the first non-empty entry of a comma/newline-separated list.
func firstCSV(s string) string {
	for _, p := range strings.FieldsFunc(s, func(r rune) bool { return r == ',' || r == '\n' }) {
		if t := strings.TrimSpace(p); t != "" {
			return t
		}
	}
	return ""
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	cfg, err := config.Load(ctx)
	if err != nil {
		slog.Error("config load failed", "err", err)
		os.Exit(1)
	}
	log := obs.NewLogger(cfg.IsProd())
	slog.SetDefault(log)

	pool, err := store.NewPool(ctx, cfg.DatabaseURL)
	if err != nil {
		log.Error("pgx pool init failed", "err", err)
		os.Exit(1)
	}
	defer pool.Close()
	st := store.New(pool)

	var blobs blobstore.Store
	switch cfg.StorageBackend {
	case "local":
		blobs, err = blobstore.NewLocal(cfg.DataDir)
	case "s3":
		blobs, err = blobstore.NewS3(cfg.S3Endpoint, cfg.S3Region, cfg.S3Bucket, cfg.S3AccessKey, cfg.S3SecretKey)
	default:
		log.Error("unsupported STORAGE_BACKEND", "backend", cfg.StorageBackend)
		os.Exit(1)
	}
	if err != nil {
		log.Error("blobstore init failed", "err", err)
		os.Exit(1)
	}

	redisOpt := asynq.RedisClientOpt{Addr: cfg.ValkeyAddr}

	// Main server: CPU-bound transcode + notifications. ffmpeg is CPU-hungry, so
	// concurrency is capped to protect the shared box.
	srv := asynq.NewServer(redisOpt, asynq.Config{
		Concurrency: 3,
		Queues:      map[string]int{"critical": 6, "default": 3, "low": 1},
	})

	// A SEPARATE server owns the "ingest" queue. asynq concurrency is per-SERVER,
	// not per-queue, and a TeraBox ingest is IO-bound + long-lived (a multi-GB pull
	// holds its worker slot for up to an hour). Isolating ingest in its own pool
	// keeps a burst of downloads from starving the app's upload→transcode pipeline.
	//
	// Each job now fans out its own parallel segment fetches, so the ceiling is
	// really IngestHLSConcurrency x this. 4 keeps a small queue of pastes moving
	// without saturating the box.
	ingestSrv := asynq.NewServer(redisOpt, asynq.Config{
		Concurrency: 4,
		Queues:      map[string]int{"ingest": 1},
	})

	// Async task client — the ingester enqueues a follow-on transcode after it
	// commits a downloaded file (same tail as the app's upload path).
	tasks := asynq.NewClient(redisOpt)
	defer tasks.Close()

	// Push sender for scheduled notification campaigns. Optional: nil when FCM is
	// unconfigured, in which case scheduled sends still write inbox rows.
	var pushSender *push.Sender
	if cfg.FirebaseCredentialsJSON != "" {
		pushSender, err = push.New(ctx, cfg.FirebaseCredentialsJSON, cfg.FirebaseProjectID)
		if err != nil {
			log.Error("push sender init failed", "err", err)
			os.Exit(1)
		}
	} else {
		log.Warn("FIREBASE_CREDENTIALS_JSON unset — scheduled pushes will write inbox only")
	}

	transcoder := video.NewTranscoder(st, blobs, log, cfg.PreviewSeconds)
	dispatcher := notify.NewDispatcher(st, pushSender, log, cfg.PublicAPIURL)

	// TeraBox -> ByteBox ingester: resolve → download → R2 → dedup → commit →
	// mint share → auto-post to the configured channel. Disabled (handler still
	// registered, harmless) when no resolver/channel is configured.
	ingester := ingest.NewIngester(st, blobs, tasks, ingest.Config{
		ResolverURL:     cfg.TeraboxResolverURL,
		ResolverSecret:  cfg.TeraboxResolverSecret,
		TelegramToken:   cfg.TelegramBotToken,
		PublicWebURL:    cfg.PublicWebURL,
		MaxBytes:        cfg.IngestMaxBytes,
		ChannelID:       cfg.IngestChannelID,
		ChannelAuthorID: cfg.IngestChannelAuthorID,
		PreviewSeconds:  cfg.IngestPreviewSeconds,
		DownloadNdus:    firstCSV(cfg.TeraboxNdusPool),
		HLSDisabled:     cfg.IngestHLSDisabled,
		HLSConcurrency:  cfg.IngestHLSConcurrency,
	}, dispatcher, log)

	mux := asynq.NewServeMux()
	mux.HandleFunc(video.TypeTranscode, transcoder.Handle)
	mux.HandleFunc(notify.TypeCampaignSend, dispatcher.Handle)
	mux.HandleFunc(notify.TypePublishPost, dispatcher.HandlePublishPost)

	ingestMux := asynq.NewServeMux()
	ingestMux.HandleFunc(ingest.TypeIngestTerabox, ingester.Handle)

	// Recurring retention push (randomised 1-3h per user, deep-links to
	// Channels). Runs as a ticker rather than an asynq task because the schedule
	// lives per-user in Postgres, not in a queue. Gated by the app_config kill
	// switch, so it stays inert until an operator turns it on.
	retention.New(st, pushSender, log, cfg.PublicAPIURL).Start(ctx)

	log.Info("worker starting", "valkey", cfg.ValkeyAddr, "storage", cfg.StorageBackend)
	if err := srv.Start(mux); err != nil {
		log.Error("worker failed", "err", err)
		os.Exit(1)
	}
	if err := ingestSrv.Start(ingestMux); err != nil {
		log.Error("ingest worker failed", "err", err)
		os.Exit(1)
	}
	<-ctx.Done()
	log.Info("worker shutting down")
	srv.Shutdown()
	ingestSrv.Shutdown()
}
