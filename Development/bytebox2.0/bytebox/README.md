# ByteBox

Cloud storage, video backup and a social layer, shipped as a Flutter app on Google
Play with a Go backend, a public share funnel on the web, and an internal admin
panel. This monorepo holds every piece that runs in production.

**Live:** [byteboxapp.com](https://byteboxapp.com) · API `api.byteboxapp.com` ·
Play Store package `com.byteboxapp.com` · app version `1.5.0+68` · database at
migration `0051`.

---

## What it does

Users get 1 TB of displayed free storage. They upload files and back up their
camera roll, stream video in-app, and share links publicly. A share link opens a
web page that plays a short teaser and then hands the visitor off into the app,
which is the growth loop the whole product is built around.

On top of that sits a messaging layer (1:1 chat, groups, channels, stories,
reactions, presence) and a marketplace where creators sell access to their files
for ByteCoin.

The commercial model is a paid tier sold through Google Play Billing via
RevenueCat, plus AdMob on the free tier.

### The storage trick

Quotas are **displayed ceilings, not reserved disk**. Real bytes live
deduplicated in object storage: the `blobs` table is content-addressed by SHA-256
with a refcount, so the same file uploaded by a thousand users costs one physical
copy. `used_bytes` tracks the logical size the user sees. The gap between logical
and physical is the margin, and it is what makes "1 TB free" affordable. Copying a
file or saving someone else's share is a refcount bump with zero bytes written.

---

## Repository layout

| Path | What it is | Stack |
|---|---|---|
| [`api/`](api/) | The backend. Everything else is a client of this. | Go 1.26, chi, pgx + sqlc, goose, asynq + Valkey, ffmpeg |
| [`app/`](app/) | The Flutter app for Android and iOS. This is the product. | Flutter, Riverpod, Dio |
| [`web/`](web/) | Public marketing site and share-link funnel. Not a file manager. | Vite, React 19, TypeScript, Tailwind v4 |
| [`admin/`](admin/) | Internal admin panel: users, analytics, push campaigns. | Vite, React 19, TypeScript, Recharts |
| [`terabot/`](terabot/) | Telegram bot that rehosts TeraBox links into ByteBox. | Node, grammY, Cloudflare Worker |
| [`docs/`](docs/) | Architecture, local setup, deployment. **Start here.** | |

New to the codebase? Read [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md), then
[`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) to get it running locally.

---

## Quick start

You need Go 1.26, Flutter (stable), Node 20+, Postgres and Redis/Valkey. Docker is
optional and only used for the local data stores.

```bash
git clone https://github.com/netsphereofficial-jpg/bytebox.git && cd bytebox
```

**Backend:**

```bash
cd api && cp .env.example .env && make dev-stack && goose -dir migrations postgres "$DATABASE_URL" up && make run
```

**App** (point it at your local API, the default is production):

```bash
cd app && flutter pub get && flutter run --dart-define=API_BASE_URL=http://localhost:8080
```

**Web:**

```bash
cd web && npm install && npm run dev
```

Full instructions, including the Android emulator host address and the MinIO
bucket setup, are in [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md).

---

## Architecture at a glance

```
                    Cloudflare
                        │
                    Caddy (:443)
        ┌───────────────┼────────────────┬──────────────┐
        ▼               ▼                ▼              ▼
   byteboxapp.com   api.byteboxapp.com  admin.       media.
   (web funnel)     (Go API :8120)      byteboxapp   byteboxapp
                        │                            (R2 custom
        ┌───────────────┼──────────────┐              domain)
        ▼               ▼              ▼                 ▲
    Postgres 17      Valkey        asynq worker ─────────┘
    (51 migrations)  (queues,      (ffmpeg transcode,
                     pub/sub,       TeraBox ingest,
                     presence)      retention push)
```

The API is one binary (`cmd/api`) and the background worker is another
(`cmd/worker`). They share the same `internal/` packages, database and Valkey
instance. Valkey does triple duty: asynq job queues, WebSocket pub/sub fan-out
across instances, and presence keys with a sliding TTL.

Real-time messaging runs over a single WebSocket at `GET /v1/ws`, authenticated
with the same JWT as the REST API. The hub in `internal/realtime/hub.go` publishes
to `rt:user:<uid>` channels so a message reaches a user on any instance.

More detail, including the request path for uploads and the video pipeline, is in
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

---

## The backend surface

252 routes under `/v1`. The handlers are grouped by concern in
`api/internal/httpapi/`:

**Storage** files, folders, upload (direct + hash-probe instant upload), download
with HTTP range, trash with a 30-day janitor, search with facets, duplicates,
copy, star, subtitles.

**Sharing** public share links with password, expiry and download caps, teaser and
poster endpoints for the web funnel, save-to-ByteBox (the refcount bump).

**Messaging** conversations, groups with roles, channels with subscribers and
scheduled posts, message reactions, edits, replies, pins, typing, presence,
comments, global search across users and messages.

**Social** stories, relationships, blocking, privacy settings, user profiles.

**Money** RevenueCat webhooks, wallet, ByteCoin earn, marketplace stores and
purchases, refund cascade.

**Ops** admin endpoints behind an `X-Internal-Token` header, analytics rollups,
force-update version gate, push notification campaigns, moderation.

---

## Things that will bite you

These are real production landmines, not hypotheticals. Each one cost a debugging
session.

**Flutter can ship stale Dart under a new version code.** Gradle caches the AOT
snapshot. Always `flutter clean` before a release build, and verify the built
`libapp.so` actually contains your new strings before uploading.

**The app defaults to the production API.** `app/lib/core/env.dart` has
`API_BASE_URL` defaulting to `https://api.byteboxapp.com` on purpose: a release
build with no dart-defines must work. Version 1.0.6 shipped with a localhost
default and could not reach the API at all. For local work you must pass the
define explicitly.

**Cloudflare caches `/downloads/*` for 24 hours.** Replacing a file in place
serves stale bytes. Version the URL instead.

**Cloudflare's free plan caps a proxied request body at 100 MB.** Larger uploads
need the resumable path.

**R2 has no hard spend cap.** A budget alert only emails you. The account also
backs another product, so an R2 outage here is not isolated to ByteBox.

**Object storage failures must not take down auth.** The S3 bucket probe at
startup is advisory by design. Do not make it fatal again.

---

## Working on this

Read [`CONTRIBUTING.md`](CONTRIBUTING.md) for branch naming, the review bar, and
what has to pass before a merge.

The short version: `go vet ./... && go test ./...` for the API, `flutter analyze
&& flutter test` for the app, `npm run build` for the two web apps. Database
changes are a new numbered file in `api/migrations/`, never an edit to an existing
one, followed by `make sqlc`.

---

## Not in this repo, on purpose

Secrets live on the server and in the operator's keychain, never in git:

- The API `.env` (JWT secret, R2 keys, MSG91 auth key, RevenueCat secret, Razorpay
  keys). `api/.env.example` documents every variable with a safe dev default.
- The Android release keystore and `android/key.properties`. Gradle falls back to
  debug signing when the file is absent, so you can build and run without it. See
  `app/android/key.properties.example`.
- Apple signing certificates, provisioning profiles and the App Store Connect API
  key.
- The Firebase service-account JSON used for FCM sends.

The Firebase **client** config files (`google-services.json`,
`GoogleService-Info.plist`) and the RevenueCat and MSG91 widget keys in
`env.dart` **are** committed. Those are public by design, they ship inside the app
binary, and the build breaks without them.

---

## License

Proprietary. See [`LICENSE`](LICENSE).
