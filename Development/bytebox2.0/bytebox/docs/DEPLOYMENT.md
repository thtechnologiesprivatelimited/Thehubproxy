# Deployment

Production runbook. Read the whole page before your first deploy.

> Deploys touch a live product with paying users. If you are not sure, ask before
> you push.

## Where things run

Everything is a co-tenant on one Hetzner box under `/srv/bytebox/`, behind a
shared Caddy that terminates TLS, behind Cloudflare.

| Host | Serves | Backed by |
|---|---|---|
| `api.byteboxapp.com` | REST + WebSocket | Go API container, `127.0.0.1:8120` |
| `byteboxapp.com` | Marketing + share funnel | static build in `/srv/bytebox/web` |
| `admin.byteboxapp.com` | Admin panel | static build in `/srv/bytebox/admin` |
| `media.byteboxapp.com` | Blobs, video, HLS | Cloudflare R2 custom domain |

The compose project in `/srv/bytebox/docker-compose.yml` runs five services:
`migrate` (one-shot), `api`, `worker`, `postgres:17-alpine`, `valkey:9`. Only the
API binds a host port, and only on loopback.

Caddy config lives at `/etc/caddy/sites/bytebox.caddy`. Reload with
`systemctl reload caddy`.

## Before you deploy: check for drift

**This is the step people skip and it has caused a real regression.**

There are several ByteBox trees on the development machine and some of them look
canonical but are not. Building from a stale one and rsyncing it once would have
rolled production back by twelve migrations' worth of code.

Migration numbers are the cheapest divergence check:

```bash
ssh root@<box> 'cd /srv/bytebox/src && ls migrations | tail -3'
ls api/migrations | tail -3
```

If those do not match, stop and work out why before doing anything else.

## Backend

```bash
# 1. Back up the current source tree on the box
ssh root@<box> 'cd /srv/bytebox && cp -a src src.bak-$(date +%Y%m%d-%H%M%S)'

# 2. Sync. Exclude .git: it is not on the box and it bloats the Docker context.
rsync -az --delete --exclude '.git' --exclude 'bin' api/ root@<box>:/srv/bytebox/src/

# 3. Build, migrate, restart
ssh root@<box> 'cd /srv/bytebox && \
  docker compose build migrate && \
  docker compose run --rm migrate && \
  docker compose up -d --force-recreate api worker'

# 4. Verify
curl -s https://api.byteboxapp.com/healthz
```

Note that `api` and `worker` have no `build:` key. They consume the
`bytebox-api:local` image that the `migrate` service builds. Running
`docker compose build api worker` reports "No services to build", which is
expected and not an error.

Check the logs after a restart: `docker compose logs --tail=50 api`.

### Rolling back

The `src.bak-*` directory from step 1 is your rollback. Restore it, rebuild,
restart. Migrations are not automatically reversible, so a rollback that crosses a
schema change needs a hand-written down migration.

## Web and admin

Both are static builds.

```bash
cd web && npm run build
rsync -az --delete --exclude 'downloads' dist/ root@<box>:/srv/bytebox/web/
```

```bash
cd admin && npm run build
rsync -az --delete dist/ root@<box>:/srv/bytebox/admin/
```

Keep `/.well-known/` on the box intact. It holds `assetlinks.json` for Android App
Links and `apple-app-site-association` for iOS Universal Links, and deleting them
silently breaks deep linking. The AASA file must be served as
`application/json`; there is a Caddy rule for that, because without it the SPA
fallback returns HTML and iOS ignores the file.

### The Cloudflare cache trap

`/downloads/*` is cached for 24 hours. **Replacing a file in place at the same
path serves the old bytes to users**, and there is no purge token configured.

The workaround: version the URL. Point `VITE_APK_VERSION` at a new filename,
rebuild the web app so the bundle hash changes, and copy the new file to the
versioned path. The HTML itself is never cached, so the new bundle is picked up
immediately.

## Mobile release

### Android

```bash
cd app
flutter clean                    # not optional, see below
flutter pub get
flutter build appbundle --release
```

**`flutter clean` is mandatory.** Gradle can serve a cached AOT snapshot, which
means a build with a fresh version code containing the *old* Dart code. It
installs, it runs, and none of your changes are in it. Before uploading, confirm
the new code is actually in the artifact:

```bash
unzip -p build/app/outputs/bundle/release/app-release.aab base/lib/arm64-v8a/libapp.so \
  | strings | grep -c '<a string you just added>'
```

If that returns 0, the build is stale. Clean again.

The Play package is `com.byteboxapp.com` and is immutable. Uploads go to the alpha
track. Signing needs `android/key.properties` and the release keystore, neither of
which is in this repo. Losing the keystore means the app can never be updated
again, so keep an offline backup.

### iOS

Bundle id is `app.bytebox.byteboxapp` (no underscore, because App Store Connect
rejects underscores). It does not need to match the Android package.

```bash
export PATH=/opt/homebrew/bin:$PATH LANG=en_US.UTF-8
flutter build ipa
```

Run `flutter build ipa` **outside** fastlane. Fastlane's bundled Ruby breaks
CocoaPods.

Uploading with `altool` can appear to hang for 45 minutes and then fail. That does
not mean it is broken. Kill it and retry. It also block-buffers stdout to a file,
so the log is not a progress indicator. Poll the builds endpoint for ground truth
instead.

### Do not upload without being asked

Building and verifying locally is fine any time. Pushing a build to Google Play or
TestFlight is an outward-facing action that needs an explicit go-ahead.

## Database backups

`/srv/bytebox/backup.sh` runs daily at 03:30 by cron: a gzipped `pg_dump` with 14
day retention into `/srv/bytebox/backups/`. Verify it is still producing files
before you do anything destructive.

## Secrets

The API `.env` lives at `/srv/bytebox/.env`, mode 600. It holds the JWT secret,
internal API token, R2 credentials, the MSG91 auth key, RevenueCat and Razorpay
secrets, and the Firebase service-account JSON. None of it is in this repo, and
`api/.env.example` documents every variable.

The MSG91 auth key is IP-whitelisted to this box, which is why it can be shared
with the other products hosted here.

## Object storage

R2 bucket `bytebox-media`. Two things to know:

**There is no hard spend cap.** A budget alert only sends an email. The only true
stop is removing the R2 subscription, and doing that is what caused a full outage
once: every object operation started returning `NotEntitled`, and paying the
outstanding invoice did **not** restore it. The subscription is a separate object
that has to be re-added in the dashboard.

If you ever see `NotEntitled`, diagnose it by comparing an account-level call
(`ListBuckets`) against a bucket-level one (`HeadBucket`). If the account-level
call fails, it is not a token scope problem and no code change will fix it.

**This account also backs another product.** An R2 outage here is not isolated to
ByteBox.

## Post-deploy checks

```bash
curl -s https://api.byteboxapp.com/healthz
curl -s https://api.byteboxapp.com/v1/config
curl -sI https://byteboxapp.com | head -1
curl -s https://byteboxapp.com/.well-known/assetlinks.json | head -5
```

Then confirm the containers are healthy and have not restarted:

```bash
ssh root@<box> 'cd /srv/bytebox && docker compose ps'
```
