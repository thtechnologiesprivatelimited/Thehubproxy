# Local development

Getting all five pieces running on a fresh machine.

## Prerequisites

| Tool | Version | Needed for |
|---|---|---|
| Go | 1.26+ | `api/` |
| Flutter | stable channel | `app/` |
| Node | 20+ | `web/`, `admin/`, `terabot/` |
| Postgres | 17 | `api/` |
| Redis or Valkey | 7+ / 9 | `api/` |
| ffmpeg | any recent | video transcode worker |
| Docker | optional | only for the local data stores |

Plus two Go tools, installed by `make tools` in `api/`:

```bash
cd api && make tools     # installs sqlc and goose
```

macOS note: CocoaPods needs a UTF-8 locale or `pod install` fails with an
encoding error.

```bash
LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8 pod install
```

## 1. Backend

```bash
cd api
cp .env.example .env
```

The defaults in `.env.example` match `compose.dev.yml`, which uses offset ports so
it does not collide with anything else you have running: Postgres on 5436, Valkey
on 6383, MinIO on 9010.

**With Docker:**

```bash
make dev-stack                          # postgres + valkey + minio
```

**Without Docker** (Homebrew Postgres and Redis are fine), create the database and
point `DATABASE_URL` and `VALKEY_ADDR` at your local services:

```bash
createdb bytebox
```

Then migrate and run:

```bash
goose -dir migrations postgres "$DATABASE_URL" up
make run                                # API on :8080
make run-worker                         # in a second terminal
```

Check it: `curl localhost:8080/healthz`.

### Object storage

`STORAGE_BACKEND=local` with a `DATA_DIR` writes blobs to disk and is the easiest
way to start. For anything touching the video pipeline or signed media URLs, use
MinIO (`compose.dev.yml` starts one) and create the `bytebox-media` bucket before
your first upload.

### OTP in development

`MOCK_OTP=true` logs the code to stdout instead of sending an SMS. Leave it on
unless you are specifically testing the MSG91 integration, which needs a real
handset and an IP-whitelisted auth key.

### After changing SQL

```bash
make sqlc      # regenerates internal/store/gen/ from queries/ + migrations/
```

Adding a table or column means a **new** numbered migration file. Never edit one
that has already run in production.

## 2. Flutter app

```bash
cd app
flutter pub get
```

**Point it at your local API.** The default is production, deliberately, so a
release build with no defines still works. For local development you must pass the
define:

```bash
flutter run --dart-define=API_BASE_URL=http://localhost:8080
```

On the Android emulator, `localhost` is the emulator itself. Use the host alias:

```bash
flutter run --dart-define=API_BASE_URL=http://10.0.2.2:8080
```

Set `ALLOWED_ORIGINS` in the API `.env` to include your dev origins.

Checks before you push:

```bash
flutter analyze
flutter test
```

### Signing

You do not need the release keystore. Gradle falls back to debug signing when
`android/key.properties` is absent, so `flutter run` and `flutter build apk` both
work out of the box. See `android/key.properties.example` if you do need to
produce a signed artifact.

### Simulator and emulator gotchas

Several of these have burned real time:

- **iOS simulator has an empty `Platform.environment`.** `simctl --setenv` and
  `SIMCTL_CHILD_*` do not reach Dart. Anything you want the app to read has to be
  a compile-time `--dart-define`.
- **Push notifications cannot fire on an iOS simulator.** There is no APNs. Test
  the in-app realtime path and the notification inbox instead.
- **`flutter run` can screenshot the old build.** If the previous app is already
  installed, waiting on an app-list check returns immediately and you capture
  stale UI. Wait for "Dart VM Service" in the run log instead.
- **Typing into Flutter fields from the hardware keyboard fails in the
  simulator.** Use `printf text | xcrun simctl pbcopy booted`, then long-press the
  field and paste.
- **Onboarding runs before the session check.** A fresh install shows onboarding
  even with a seeded token, so a debug session seed also has to set the
  `onboarding.seen` and `consent.accepted` flags.

## 3. Web funnel

```bash
cd web
npm install
cp .env.example .env          # set VITE_API_BASE
npm run dev                   # http://localhost:5173
```

The API needs `http://localhost:5173` in `ALLOWED_ORIGINS`. The public share view
(`GET /v1/shares/:token`) needs no auth, so you can develop the funnel against
production data if you have a real share token.

```bash
npm run build                 # must pass before you push
```

## 4. Admin panel

```bash
cd admin
npm install
npm run dev                   # http://localhost:5174
```

Admin requests carry an `X-Internal-Token` header rather than a user JWT. Set
`INTERNAL_API_TOKEN` in the API `.env` and add the admin origin to
`ALLOWED_ORIGINS`.

## 5. Telegram bot

```bash
cd terabot/bot
npm install
cp .env.example .env
npm test
```

The bot needs a BotFather token and a shared `BYTEBOX_BOT_TOKEN` matching the
API's. The resolver in `terabot/resolver/` is a Cloudflare Worker that holds the
TeraBox cookie pool.

Everything is testable except the live TeraBox resolve, which needs a real `ndus`
cookie. The tests stub that boundary and cover both sides of it.

## Running the test suites

```bash
cd api    && go vet ./... && go test ./... -count=1
cd app    && flutter analyze && flutter test
cd web    && npm run build
cd admin  && npm run build
cd terabot/bot && npm test
```

## Troubleshooting

**App builds but shows no data.** You almost certainly forgot
`--dart-define=API_BASE_URL`. It silently talks to production, or to nothing.

**Release build ships old Dart code.** Gradle caches the AOT snapshot. Run
`flutter clean` first, then verify the new strings are actually in the built
`libapp.so` before uploading anything.

**Uploads over 100 MB fail through a proxy.** Cloudflare's free plan caps proxied
request bodies at 100 MB. Test large uploads against the origin directly.

**`pod install` fails with an encoding error.** Prefix with
`LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8`.

**Scripts get a 403 from the API.** Cloudflare blocks the default
`Python-urllib` user agent. Send a browser user agent. curl is fine as-is.
