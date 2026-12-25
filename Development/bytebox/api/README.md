# ByteBox API

Go backend for ByteBox — a TeraBox-style cloud storage & video-backup service.
Powers the web app (`bytebox-web`) and the Flutter app (`bytebox-app`).

Stack: chi · pgx + sqlc · goose · asynq + Valkey · JWT · tusd (Phase 2) · ffmpeg
worker (Phase 3) · S3-compatible object storage (MinIO dev / Cloudflare R2 prod).

## Layout

```
cmd/api          HTTP server
cmd/worker       asynq worker (video transcode pipeline, Phase 3)
internal/config  env-driven config (fail-fast validation)
internal/auth    JWT, phone OTP (MSG91), password hashing, Google/Apple verify
internal/store   pgx pool + sqlc-generated queries (gen/) + .sql sources (queries/)
internal/httpapi chi router + thin handlers
migrations       goose SQL migrations (single source of truth for sqlc)
```

## Local dev

Prereqs: Go 1.26, Postgres, Redis/Valkey, `sqlc`, `goose`. (`make tools` installs
sqlc + goose.) A `compose.dev.yml` is provided for Docker users (Postgres :5436,
Valkey :6383, MinIO :9010); without Docker, point `DATABASE_URL`/`VALKEY_ADDR` at
local services.

```bash
cp .env.example .env                 # adjust DATABASE_URL / VALKEY_ADDR as needed
make sqlc                            # regenerate query code after editing .sql
goose -dir migrations postgres "$DATABASE_URL" up
make run                             # API on :8080
make run-worker                      # worker
```

## Auth surface (`/v1/auth/*`)

`register` · `login` (email+password) · `otp/request` + `otp/verify` (phone, MSG91)
· `google` · `apple` (iOS phase) · `refresh` (rotating) · `logout`. Access tokens
are stateless 24h JWTs; refresh tokens are opaque, stored hashed, rotated on use.

## Storage model

Quotas are **displayed ceilings**, not reserved disk — free users see 1 TiB,
premium "unlimited" (`quota_bytes = -1`). Real bytes live deduplicated in object
storage: the `blobs` table is content-addressed by SHA-256 with a `refcount`, so
identical uploads across users cost one physical copy. `used_bytes` tracks the
*logical* size the user sees; the gap is the margin. See `migrations/0001_core.sql`.

## Deploy

`deploy/docker-compose.yml` → `/srv/bytebox/` on netsphere-prod behind the shared
`/srv/edge` Caddy + Cloudflare. Image built via GitHub Actions → ghcr.io.
