// Package config loads + validates runtime configuration from the environment.
// Fails fast so the service never boots half-configured.
package config

import (
	"context"
	"errors"
	"strings"

	"github.com/sethvargo/go-envconfig"
)

type Config struct {
	// HTTP
	Port string `env:"PORT,default=8080"`
	Env  string `env:"APP_ENV,default=development"`

	// Data stores
	DatabaseURL string `env:"DATABASE_URL,required"`
	ValkeyAddr  string `env:"VALKEY_ADDR,default=localhost:6379"`

	// Auth
	JWTSecret     string `env:"JWT_SECRET"`
	InternalToken string `env:"INTERNAL_API_TOKEN"` // gates /internal/*

	// Public base URLs (share links, signed media URLs, OAuth redirects).
	PublicWebURL string `env:"PUBLIC_WEB_URL,default=http://localhost:5173"`
	PublicAPIURL string `env:"PUBLIC_API_URL,default=http://localhost:8080"`

	// TeraBox -> ByteBox converter bot (Telegram). The /bot ingest surface is
	// disabled unless BotToken is set. The worker resolves via a self-hosted
	// resolver (CF Worker) that holds the ndus cookie pool.
	BotToken              string `env:"BYTEBOX_BOT_TOKEN"`                   // X-Bot-Token secret for /bot
	TeraboxResolverURL    string `env:"TERABOX_RESOLVER_URL"`                // self-hosted resolver base URL
	TeraboxResolverSecret string `env:"TERABOX_RESOLVER_SECRET"`             // optional X-Resolver-Token
	TelegramBotToken      string `env:"TELEGRAM_BOT_TOKEN"`                  // BotFather token, for worker callbacks
	IngestMaxBytes        int64  `env:"INGEST_MAX_BYTES,default=5368709120"` // 5 GiB per-file cap
	// Auto-post every ingested video to this channel (empty = disabled). The post
	// shows a short looping preview and links to the full video via the share.
	IngestChannelID       string `env:"INGEST_CHANNEL_ID"`
	IngestChannelAuthorID string `env:"INGEST_CHANNEL_AUTHOR_ID"`         // author_id for the auto-post (channel owner)
	IngestPreviewSeconds  int    `env:"INGEST_PREVIEW_SECONDS,default=3"` // length of the in-channel preview clip
	// Free-account ndus cookie pool (also used by the resolver). The worker uses
	// the first entry as the Cookie when fetching the resolved TeraBox CDN URL.
	TeraboxNdusPool string `env:"TERABOX_NDUS_POOL"`
	// Ingest normally pulls TeraBox's unthrottled HLS segments in parallel, which
	// measured ~50x faster than the direct link but yields a 480p rendition on a
	// free account. Set INGEST_HLS_DISABLED=true to force original quality and
	// accept the ~90 KB/s throttle instead.
	IngestHLSDisabled    bool `env:"INGEST_HLS_DISABLED,default=false"`
	IngestHLSConcurrency int  `env:"INGEST_HLS_CONCURRENCY,default=12"`
	// Channels every account is subscribed to on sign-in (comma-separated UUIDs).
	// Runs on each session issuance — register, login, AND refresh — so existing
	// users flow in organically on their next app open; idempotent per user.
	AutoJoinChannelIDs string `env:"AUTO_JOIN_CHANNEL_IDS"`
	// Phones exempt from the auto-join above (Play/App Store review + demo
	// accounts). Comma-separated, matched against the normalised `+<digits>`
	// form stored on users.phone.
	AutoJoinExcludePhones string `env:"AUTO_JOIN_EXCLUDE_PHONES"`

	// CORS — comma-separated web origins.
	AllowedOrigins string `env:"ALLOWED_ORIGINS,default=http://localhost:5173"`

	// Phone OTP (MSG91). MockOTP logs codes instead of sending — dev only.
	MSG91AuthKey    string `env:"MSG91_AUTHKEY"`
	MSG91TemplateID string `env:"MSG91_OTP_TEMPLATE_ID"`
	MockOTP         bool   `env:"MOCK_OTP,default=false"`
	DemoOTPCode     string `env:"DEMO_OTP_CODE"`
	TestPhoneCodes  string `env:"TEST_PHONE_CODES"`

	// Social sign-in (ID tokens verified server-side).
	GoogleClientID string `env:"GOOGLE_CLIENT_ID"`
	AppleClientID  string `env:"APPLE_CLIENT_ID"`

	// Transactional email (SMTP, e.g. Zoho) for account email verification.
	// Unset host/from disables sending (verification codes just won't be emailed).
	SMTPHost     string `env:"SMTP_HOST"`
	SMTPPort     int    `env:"SMTP_PORT,default=587"`
	SMTPUser     string `env:"SMTP_USER"`
	SMTPPass     string `env:"SMTP_PASS"`
	SMTPFrom     string `env:"SMTP_FROM"`
	SMTPFromName string `env:"SMTP_FROM_NAME,default=ByteBox"`

	// Blob storage backend. 'local' = on-disk filestore at DataDir (dev / single
	// box); 's3' = S3-compatible (R2). The upload/dedup code is identical either way.
	StorageBackend string `env:"STORAGE_BACKEND,default=local"`
	DataDir        string `env:"DATA_DIR,default=./data"`

	// Object storage (S3-compatible: MinIO in dev, Cloudflare R2 in prod).
	S3Endpoint       string `env:"S3_ENDPOINT"`
	S3Region         string `env:"S3_REGION,default=auto"`
	S3Bucket         string `env:"S3_BUCKET,default=bytebox-media"`
	S3AccessKey      string `env:"S3_ACCESS_KEY_ID"`
	S3SecretKey      string `env:"S3_SECRET_ACCESS_KEY"`
	S3ForcePathStyle bool   `env:"S3_FORCE_PATH_STYLE,default=true"`
	MediaPublicBase  string `env:"MEDIA_PUBLIC_BASE"`
	// When true (and the backend can presign, i.e. S3/R2), large downloads +
	// video playback 302-redirect to a direct R2 URL so bytes bypass the box.
	// Kill-switch: set DOWNLOAD_REDIRECT=false to revert to proxying, no app change.
	DownloadRedirect bool `env:"DOWNLOAD_REDIRECT,default=true"`

	// HMAC key for signed private-media URLs.
	MediaSigningKey string `env:"MEDIA_SIGNING_KEY"`

	// Public share preview: seconds of a shared video that play before the
	// "Watch full video" wall (TeraBox-style preview). Advertised to the website
	// and the app as `preview_seconds`, and the length of the teaser asset the
	// transcode worker cuts.
	PreviewSeconds int `env:"PREVIEW_SECONDS,default=10"`

	// Razorpay (web subscriptions).
	RazorpayKeyID         string `env:"RAZORPAY_KEY_ID"`
	RazorpayKeySecret     string `env:"RAZORPAY_KEY_SECRET"`
	RazorpayWebhookSecret string `env:"RAZORPAY_WEBHOOK_SECRET"`

	// Store billing via RevenueCat (Google Play). Deliberately NOT `required`:
	// an unset token fails the webhook closed (every delivery 401s) and the
	// REST client reports itself unconfigured, so a missing value degrades to
	// "no grants" rather than crash-looping the container on deploy.
	RCSecretAPIKey         string `env:"RC_SECRET_API_KEY"`
	RCProjectID            string `env:"RC_PROJECT_ID"`
	RevenueCatWebhookToken string `env:"REVENUECAT_WEBHOOK_TOKEN"`

	// Push notifications (Firebase Cloud Messaging). FirebaseCredentialsJSON is
	// the full service-account key JSON as a single env string; when unset push
	// is simply disabled (admin notify returns 503).
	FirebaseCredentialsJSON string `env:"FIREBASE_CREDENTIALS_JSON"`
	FirebaseProjectID       string `env:"FIREBASE_PROJECT_ID"`

	// Feature flags
	AllowSeed bool `env:"ALLOW_SEED,default=false"`

	// Group / channel capacity caps (0 = unlimited). Enforced race-safely at the
	// moment of joining, so the limit is never exceeded under concurrent joins.
	MaxGroupMembers   int `env:"MAX_GROUP_MEMBERS,default=200000"`
	MaxChannelMembers int `env:"MAX_CHANNEL_MEMBERS,default=200000"`

	// Mobile app version gate (served by GET /v1/version). Raise APP_MIN_BUILD to
	// force stale installs to update; no app release needed.
	AppMinBuild      int    `env:"APP_MIN_BUILD,default=1"`
	AppLatestBuild   int    `env:"APP_LATEST_BUILD,default=7"`
	AppLatestName    string `env:"APP_LATEST_NAME,default=1.0.0"`
	AppStoreURL      string `env:"APP_STORE_URL,default=https://play.google.com/store/apps/details?id=app.bytebox.bytebox_app"`
	AppUpdateMessage string `env:"APP_UPDATE_MESSAGE,default=A new version of ByteBox is available."`
}

func Load(ctx context.Context) (*Config, error) {
	var c Config
	if err := envconfig.Process(ctx, &c); err != nil {
		return nil, err
	}
	if err := c.validate(); err != nil {
		return nil, err
	}
	return &c, nil
}

func (c *Config) IsProd() bool { return strings.EqualFold(c.Env, "production") }

func (c *Config) Origins() []string {
	out := []string{}
	for _, o := range strings.Split(c.AllowedOrigins, ",") {
		if t := strings.TrimSpace(o); t != "" {
			out = append(out, t)
		}
	}
	return out
}

// knownDefaults are the placeholder secrets shipped in .env.example — they must
// never reach production (anyone with repo access could forge tokens).
var knownDefaults = map[string]bool{
	"dev-only-secret-change-me-32characters-min": true,
	"dev-only-secret-do-not-use-in-prod":         true,
	"dev-internal-token":                         true,
	"dev-media-signing-key-change-me":            true,
}

func (c *Config) validate() error {
	var errs []string
	if c.IsProd() {
		if len(c.JWTSecret) < 32 {
			errs = append(errs, "JWT_SECRET must be >=32 chars in production")
		}
		if knownDefaults[c.JWTSecret] {
			errs = append(errs, "JWT_SECRET must be a unique production secret, not the committed dev default")
		}
		if knownDefaults[c.InternalToken] {
			errs = append(errs, "INTERNAL_API_TOKEN must not be the committed dev default")
		}
		if knownDefaults[c.MediaSigningKey] {
			errs = append(errs, "MEDIA_SIGNING_KEY must not be the committed dev default")
		}
		if c.InternalToken == "" {
			errs = append(errs, "INTERNAL_API_TOKEN must be set in production")
		}
		if c.MockOTP {
			errs = append(errs, "MOCK_OTP must be false in production")
		}
		if c.DemoOTPCode != "" {
			errs = append(errs, "DEMO_OTP_CODE must be empty in production")
		}
		if len(c.MediaSigningKey) < 16 {
			errs = append(errs, "MEDIA_SIGNING_KEY must be set in production")
		}
		if c.S3Endpoint == "" || c.S3AccessKey == "" {
			errs = append(errs, "S3_* object storage must be configured in production")
		}
	}
	if len(errs) > 0 {
		return errors.New("config: " + strings.Join(errs, "; "))
	}
	return nil
}
