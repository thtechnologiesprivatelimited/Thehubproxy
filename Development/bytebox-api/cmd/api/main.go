package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/hibiken/asynq"
	"github.com/redis/go-redis/v9"

	"github.com/netsphereofficial-jpg/bytebox-api/internal/auth"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/blobstore"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/email"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/config"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/httpapi"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/msg91widget"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/notify"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/obs"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/push"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/realtime"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/store"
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
	if err := pool.Ping(ctx); err != nil {
		log.Error("postgres unreachable", "err", err)
		os.Exit(1)
	}

	rdb := redis.NewClient(&redis.Options{Addr: cfg.ValkeyAddr})
	if err := rdb.Ping(ctx).Err(); err != nil {
		log.Error("valkey unreachable", "err", err, "addr", cfg.ValkeyAddr)
		os.Exit(1)
	}

	tasks := asynq.NewClient(asynq.RedisClientOpt{Addr: cfg.ValkeyAddr})
	defer tasks.Close()

	jwtSecret := cfg.JWTSecret
	if jwtSecret == "" {
		jwtSecret = "dev-only-secret-do-not-use-in-prod"
		log.Warn("JWT_SECRET unset — using dev secret")
	}

	// Blob storage. 'local' for dev / single box; swap for an S3 impl (R2) later.
	var blobs blobstore.Store
	switch cfg.StorageBackend {
	case "local":
		local, err := blobstore.NewLocal(cfg.DataDir)
		if err != nil {
			log.Error("blobstore init failed", "err", err)
			os.Exit(1)
		}
		blobs = local
		log.Info("blob storage", "backend", "local", "dir", cfg.DataDir)
	case "s3":
		s3, err := blobstore.NewS3(cfg.S3Endpoint, cfg.S3Region, cfg.S3Bucket, cfg.S3AccessKey, cfg.S3SecretKey)
		if err != nil {
			log.Error("s3 blobstore init failed", "err", err)
			os.Exit(1)
		}
		blobs = s3
		log.Info("blob storage", "backend", "s3", "bucket", cfg.S3Bucket)
	default:
		log.Error("unsupported STORAGE_BACKEND (use 'local' or 's3')", "backend", cfg.StorageBackend)
		os.Exit(1)
	}

	// Push notifications (FCM). Optional: when FIREBASE_CREDENTIALS_JSON is unset
	// the Sender stays nil and the admin notify endpoint returns 503.
	var pushSender *push.Sender
	if cfg.FirebaseCredentialsJSON != "" {
		pushSender, err = push.New(ctx, cfg.FirebaseCredentialsJSON, cfg.FirebaseProjectID)
		if err != nil {
			log.Error("push sender init failed", "err", err)
			os.Exit(1)
		}
		log.Info("push notifications enabled", "project", cfg.FirebaseProjectID)
	} else {
		log.Warn("FIREBASE_CREDENTIALS_JSON unset — push notifications disabled")
	}

	st := store.New(pool)
	// Realtime hub for chat + channels, fanning out over Valkey pub/sub.
	rtHub := realtime.NewHub(ctx, rdb, log)
	deps := httpapi.Deps{
		Log:               log,
		Pool:              pool,
		St:                st,
		JWT:               auth.NewManager(jwtSecret, "bytebox", 24*time.Hour, 60*24*time.Hour),
		OTP:               auth.NewOTPService(rdb, cfg.MSG91AuthKey, cfg.MSG91TemplateID, cfg.MockOTP, cfg.DemoOTPCode, auth.ParseTestPhoneCodes(cfg.TestPhoneCodes), log),
		Social:            auth.NewSocialVerifier(cfg.GoogleClientID, cfg.AppleClientID),
		MSG91Widget:       msg91widget.New(cfg.MSG91AuthKey),
		Blobs:             blobs,
		Tasks:             tasks,
		Push:              pushSender,
		Notify:            notify.NewDispatcher(st, pushSender, log),
		Email: &email.Sender{
			Host: cfg.SMTPHost, Port: cfg.SMTPPort, User: cfg.SMTPUser,
			Pass: cfg.SMTPPass, From: cfg.SMTPFrom, FromName: cfg.SMTPFromName,
		},
		RT: rtHub,
		InternalToken:     cfg.InternalToken,
		PublicWebURL:      cfg.PublicWebURL,
		PublicAPIURL:      cfg.PublicAPIURL,
		MediaPublicBase:   cfg.MediaPublicBase,
		PresignDownloads:  cfg.DownloadRedirect,
		PreviewSeconds:    cfg.PreviewSeconds,
		Origins:           cfg.Origins(),
		AppMinBuild:       cfg.AppMinBuild,
		AppLatestBuild:    cfg.AppLatestBuild,
		AppLatestName:     cfg.AppLatestName,
		AppStoreURL:       cfg.AppStoreURL,
		AppUpdateMessage:  cfg.AppUpdateMessage,
		MaxGroupMembers:   cfg.MaxGroupMembers,
		MaxChannelMembers: cfg.MaxChannelMembers,
	}

	// Daily janitor: permanently purge recycle-bin files past the 30-day window
	// and GC their blobs.
	deps.StartJanitor(ctx)

	// Hourly sweep: purge channel posts past each channel's auto-delete window.
	deps.StartChannelAutoDelete(ctx)

	// Analytics rollup: aggregate per-day metrics into daily_metrics and prune the
	// raw event log. Runs at boot, then every 6 hours.
	deps.StartRollup(ctx)

	srv := &http.Server{
		Addr:              ":" + cfg.Port,
		Handler:           httpapi.NewRouter(deps),
		ReadHeaderTimeout: 10 * time.Second,
	}

	go func() {
		log.Info("api listening", "port", cfg.Port, "env", cfg.Env)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Error("server failed", "err", err)
			stop()
		}
	}()

	<-ctx.Done()
	log.Info("shutting down")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = srv.Shutdown(shutdownCtx)
}
