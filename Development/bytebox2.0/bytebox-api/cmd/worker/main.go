// Worker consumes async tasks — currently the video transcode pipeline
// (ffmpeg → poster + teaser + 720p stream → object storage).
package main

import (
	"context"
	"log/slog"
	"os"
	"os/signal"
	"syscall"

	"github.com/hibiken/asynq"

	"github.com/netsphereofficial-jpg/bytebox-api/internal/blobstore"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/config"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/notify"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/obs"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/push"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/store"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/video"
)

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

	srv := asynq.NewServer(
		asynq.RedisClientOpt{Addr: cfg.ValkeyAddr},
		asynq.Config{
			// ffmpeg is CPU-hungry — cap concurrency so it never starves the box.
			Concurrency: 2,
			Queues:      map[string]int{"critical": 6, "default": 3, "low": 1},
		},
	)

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

	transcoder := video.NewTranscoder(st, blobs, log)
	dispatcher := notify.NewDispatcher(st, pushSender, log)
	mux := asynq.NewServeMux()
	mux.HandleFunc(video.TypeTranscode, transcoder.Handle)
	mux.HandleFunc(notify.TypeCampaignSend, dispatcher.Handle)
	mux.HandleFunc(notify.TypePublishPost, dispatcher.HandlePublishPost)

	log.Info("worker starting", "valkey", cfg.ValkeyAddr, "storage", cfg.StorageBackend)
	if err := srv.Run(mux); err != nil {
		log.Error("worker failed", "err", err)
		os.Exit(1)
	}
}
