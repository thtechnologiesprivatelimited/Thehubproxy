package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/google/uuid"
	"github.com/hibiken/asynq"
	"github.com/redis/go-redis/v9"

	"github.com/netsphereofficial-jpg/bytebox-api/internal/auth"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/blobstore"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/config"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/email"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/httpapi"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/ingest"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/msg91widget"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/notify"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/obs"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/push"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/realtime"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/revenuecat"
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
		Log:         log,
		Pool:        pool,
		St:          st,
		JWT:         auth.NewManager(jwtSecret, "bytebox", 24*time.Hour, 60*24*time.Hour),
		OTP:         auth.NewOTPService(rdb, cfg.MSG91AuthKey, cfg.MSG91TemplateID, cfg.MockOTP, cfg.DemoOTPCode, auth.ParseTestPhoneCodes(cfg.TestPhoneCodes), log),
		Social:      auth.NewSocialVerifier(cfg.GoogleClientID, cfg.AppleClientID),
		MSG91Widget: msg91widget.New(cfg.MSG91AuthKey),
		Blobs:       blobs,
		Tasks:       tasks,
		Push:        pushSender,
		Notify:      notify.NewDispatcher(st, pushSender, log, cfg.PublicAPIURL),
		Email: &email.Sender{
			Host: cfg.SMTPHost, Port: cfg.SMTPPort, User: cfg.SMTPUser,
			Pass: cfg.SMTPPass, From: cfg.SMTPFrom, FromName: cfg.SMTPFromName,
		},
		RT:                    rtHub,
		RC:                    revenuecat.New(cfg.RCSecretAPIKey, cfg.RCProjectID),
		RCWebhookToken:        cfg.RevenueCatWebhookToken,
		InternalToken:         cfg.InternalToken,
		BotToken:              cfg.BotToken,
		TeraboxJobs:           ingest.NewRepo(pool),
		PublicWebURL:          cfg.PublicWebURL,
		PublicAPIURL:          cfg.PublicAPIURL,
		MediaPublicBase:       cfg.MediaPublicBase,
		PresignDownloads:      cfg.DownloadRedirect,
		PreviewSeconds:        cfg.PreviewSeconds,
		Origins:               cfg.Origins(),
		AppMinBuild:           cfg.AppMinBuild,
		AppLatestBuild:        cfg.AppLatestBuild,
		AppLatestName:         cfg.AppLatestName,
		AppStoreURL:           cfg.AppStoreURL,
		AppUpdateMessage:      cfg.AppUpdateMessage,
		MaxGroupMembers:       cfg.MaxGroupMembers,
		MaxChannelMembers:     cfg.MaxChannelMembers,
		AutoJoinChannels:      parseChannelIDs(cfg.AutoJoinChannelIDs, log),
		AutoJoinExcludePhones: parsePhoneSet(cfg.AutoJoinExcludePhones),
	}

	// Daily janitor: permanently purge recycle-bin files past the 30-day window
	// and GC their blobs.
	deps.StartJanitor(ctx)

	// Hourly sweep: purge channel posts past each channel's auto-delete window.
	deps.StartChannelAutoDelete(ctx)
	deps.StartStoryExpiry(ctx)

	// Analytics rollup: aggregate per-day metrics into daily_metrics and prune the
	// raw event log. Runs at boot, then every 6 hours.
	deps.StartRollup(ctx)

	// Hourly billing sweep: downgrade subscribers whose subscription lapsed.
	// users.plan has no expiry of its own, so this is the backstop for a
	// RevenueCat EXPIRATION webhook that never arrives.
	deps.StartSubscriptionSweeper(ctx)
	if cfg.RCSecretAPIKey != "" && cfg.RCProjectID != "" {
		log.Info("store billing enabled", "rc_project", cfg.RCProjectID,
			"webhook_token_set", cfg.RevenueCatWebhookToken != "")
	} else {
		log.Warn("RC_SECRET_API_KEY/RC_PROJECT_ID unset — store billing reconcile disabled")
	}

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

// parsePhoneSet builds a lookup of phones exempt from channel auto-join.
// Entries are normalised to the `+<digits>` form users.phone stores, so
// "8349337625", "918349337625" and "+91 8349337625" all match the same account.
func parsePhoneSet(csv string) map[string]bool {
	out := map[string]bool{}
	for _, part := range strings.Split(csv, ",") {
		var digits strings.Builder
		for _, r := range part {
			if r >= '0' && r <= '9' {
				digits.WriteRune(r)
			}
		}
		if digits.Len() == 0 {
			continue
		}
		out["+"+digits.String()] = true
	}
	return out
}

// parseChannelIDs turns the comma-separated AUTO_JOIN_CHANNEL_IDS env value into
// UUIDs, logging (not dying on) malformed entries — a typo in one id must not
// take the API down.
func parseChannelIDs(csv string, log *slog.Logger) []uuid.UUID {
	var out []uuid.UUID
	for _, part := range strings.Split(csv, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		id, err := uuid.Parse(part)
		if err != nil {
			log.Warn("AUTO_JOIN_CHANNEL_IDS: skipping malformed id", "value", part)
			continue
		}
		out = append(out, id)
	}
	return out
}
