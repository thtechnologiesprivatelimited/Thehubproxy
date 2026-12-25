# ByteBox — New-Mac Migration Bundle (2026-06-22)

Everything needed to continue ByteBox (and your Claude working memory) on a new Mac. The live
infrastructure (Hetzner box + Cloudflare + R2 + Firebase) **does not move** — it keeps running; the new
Mac just needs the code, the secret files, and SSH access.

---

## 0. Transfer this whole folder securely

AirDrop / encrypted-USB the entire `ByteBox-Migration/` folder to the new Mac (it's ~32 MB).
**`secrets/` contains real private keys and passwords** — keep it off cloud drives, and **delete the
`secrets/` copy after you've placed the files** (Section 3). Don't email or Slack it.

```
ByteBox-Migration/
├── MIGRATION.md              ← this guide
├── code/                     ← clean source tarballs (no build artifacts)
│   ├── bytebox-api.tgz        (Go backend)
│   ├── bytebox-app-src.tgz    (Flutter app)
│   └── bytebox-web-src.tgz    (React marketing/share site)
├── secrets/                  ← HANDLE CAREFULLY, delete after placing
│   ├── android/  bytebox-release.jks, key.properties     (⚠ keystore = the ONLY way to update the Play app)
│   ├── firebase/ google-services.json, GoogleService-Info.plist
│   ├── apple/    AuthKey_PA2QJC6K96.p8 (+ B6UMLGZZPP, 554JGG6F22)
│   ├── fastlane/ Appfile, Fastfile, certs/, profiles/, ExportOptions.plist, Runner.entitlements
│   ├── web/      .env.production, .env
│   ├── server/   bytebox.env, fcm-sa.json, compose.prod.yml   (box backup — DR only)
│   └── ssh/      id_ed25519(.pub), id_rsa(.pub)              (box access)
└── claude-memory/            ← 71 memory files = your whole Claude knowledge base
```

---

## 1. Install tooling on the new Mac

| Tool | Version on old Mac | Install |
|---|---|---|
| Flutter | 3.41.8 (stable) | `git clone` flutter or fvm; then `flutter doctor` |
| Go | 1.26.3 | `brew install go` |
| sqlc | 1.31.1 | `brew install sqlc` |
| Node | 26.0.0 | `brew install node` (or nvm) |
| Xcode | 26.5 | App Store + `xcode-select --install` |
| CocoaPods | — | `brew install cocoapods` (⚠ locale fix below) |
| Android SDK | `~/Library/Android/sdk` | Android Studio → SDK + build-tools + NDK |
| librsvg (rsvg-convert) | 2.62 | `brew install librsvg` (used for the Telegram SVG board) |
| ffmpeg | — | only on the box (video worker) — not needed locally |

**CocoaPods locale gotcha (this Mac hit it):** `pod install` crashes with an ASCII-8BIT error unless run
with `LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8 pod install`.

---

## 2. Place the code

ByteBox repos are **not git repos** — restore from the tarballs into the same path layout
(`~/Development/` keeps the Claude project hash + all the absolute paths in memory working):

```bash
mkdir -p ~/Development && cd ~/Development
tar xzf .../code/bytebox-api.tgz
tar xzf .../code/bytebox-app-src.tgz
tar xzf .../code/bytebox-web-src.tgz
# Flutter app:
cd ~/Development/bytebox-app && flutter pub get && (cd ios && LANG=en_US.UTF-8 pod install)
# Backend:
cd ~/Development/bytebox-api && go mod download && sqlc generate && go build ./...
# Web:
cd ~/Development/bytebox-web && npm install
```

> Keeping the path **`/Users/<you>/Development`** identical matters: the Claude memory + plan files are
> keyed to that path, and the build/deploy scripts use absolute paths. If your new username differs, the
> Claude project hash changes (Section 4 note).

## 3. Place the secret files (gitignored — not in the tarballs)

```bash
APP=~/Development/bytebox-app
cp secrets/android/bytebox-release.jks        $APP/android/app/
cp secrets/android/key.properties             $APP/android/
cp secrets/firebase/google-services.json      $APP/android/app/
cp secrets/firebase/GoogleService-Info.plist  $APP/ios/Runner/
cp -R secrets/fastlane/fastlane               $APP/ios/
cp secrets/fastlane/ExportOptions.plist       $APP/ios/
cp secrets/fastlane/Runner.entitlements       $APP/ios/Runner/
cp secrets/web/.env.production secrets/web/.env ~/Development/bytebox-web/
# Apple keys live in ~/Downloads (fastlane + APNs expect them there):
cp secrets/apple/AuthKey_*.p8 ~/Downloads/
# SSH (box access) — verify before copying so you don't clobber existing keys:
cp secrets/ssh/id_ed25519* secrets/ssh/id_rsa* ~/.ssh/ && chmod 600 ~/.ssh/id_ed25519 ~/.ssh/id_rsa
ssh root@91.99.100.173 'echo box-ok'   # should print box-ok
```
`secrets/server/` (`bytebox.env`, `fcm-sa.json`) is a **disaster-recovery backup** of what's on the box —
you don't place it locally; it's there in case the box is ever rebuilt.

**After placing everything, delete the `secrets/` folder from the transferred copy.**

## 4. Restore Claude memory + plan

```bash
mkdir -p ~/.claude/projects/-Users-<you>-Development/memory
cp claude-memory/* ~/.claude/projects/-Users-<you>-Development/memory/
```
Replace `<you>` with your macOS username (if it's `itsnikhilsahu`, the dir is
`-Users-itsnikhilsahu-Development`). These 71 files are the full Claude knowledge base for **all** your
projects (ByteBox, Unfyltered, StepzSync, Shubhly, Vehicle Duniya, etc.). The **gap-closure plan** is at
`~/.claude/plans/we-have-build-an-async-summit.md` — copy that too if you grabbed it (it wasn't auto-bundled).

---

## 5. Reference card (non-secret — secrets are in the files)

**Live infra**
- Domains: `byteboxapp.com` (site), `api.byteboxapp.com` (API), media in R2 bucket `bytebox-media`.
- Prod box: **Hetzner Nuremberg CPX42, `root@91.99.100.173`** (IPv6 `2a01:4f8:1c1a:d56c::1`), Ubuntu 24.04.
  ByteBox runs as docker-compose at **`/srv/bytebox/`** (pg17 + valkey + api + worker) behind Caddy + Cloudflare.
  Co-tenant box (also hosts unfyltered, shubhly, etc.). **DB is at migration version 0007 (v7).**
- R2: Cloudflare account `30589ac244cade71726e3ba79b16edfd`, bucket `bytebox-media`. **Keys live in the box `.env`.**

**Android** — package `app.bytebox.bytebox_app`, keystore `bytebox-release.jks`,
release cert SHA-256 `267b789ef0ef490856ed25273d2f32f910127c6b7bf11e05ec4c1a3d5681d293`
(matches `byteboxapp.com/.well-known/assetlinks.json` — keep the keystore or App Links break).

**iOS** — bundle id `app.bytebox.byteboxapp`, ASC app id **6780484185** ("ByteBox - Cloud Storage"),
Apple Team `PNQWDPQ48M`, ASC API key `PA2QJC6K96` (issuer `b76889b0-eb63-4631-8c3a-b900c2f89e8d`).
Apple account holder = `smrtisahu12@gmail.com`. (iOS/IPA/IAP currently deferred per your call.)

**Firebase / FCM** — project `famtubex-35819` (display "ByteBox"), project # `264253695167`,
Android app `1:264253695167:android:c9cc026fd3e8e2cfaf920a`, iOS app `1:264253695167:ios:eb1c3e89e207ebdcaf920a`.
Service account `firebase-adminsdk-fbsvc@famtubex-35819` → `fcm-sa.json` (on box + in `secrets/server/`).
Firebase CLI is logged in as `netsphere.official@gmail.com`.

**MSG91 phone OTP** — widget id `366676694769373138393435`, tokenAuth `515542THY0A44G6a01e6b6P1`
(client-embedded, semi-public). The server-secret `MSG91_AUTHKEY` is in the box `.env` and is **IP-whitelisted
to the box** (same account as Unfyltered).

**Test account:** `test@byteboxapp.com` / `ByteBox@2026`.

---

## 6. Build & deploy runbooks

**⚠ The #1 gotcha:** `lib/core/env.dart` `apiBaseUrl` defaults to `http://localhost:8080`. **Every release/QA
build MUST pass** `--dart-define=API_BASE_URL=https://api.byteboxapp.com` or the app can't reach the API.

**Android APK (release):**
```bash
cd ~/Development/bytebox-app
flutter build apk --release --dart-define=API_BASE_URL=https://api.byteboxapp.com
# → build/app/outputs/flutter-apk/app-release.apk
```

**Publish APK to the website** (Cloudflare caches `/downloads/*.apk` for 24h — versioning the filename avoids
serving a stale build; the site HTML is `DYNAMIC`/uncached so a web rebuild picks up the new URL):
```bash
# 1) version the URL in bytebox-web/.env.production:  VITE_APK_URL=.../downloads/bytebox-1.0.0-bN.apk
# 2) npm run build  (new bundle hash)
# 3) scp app-release.apk root@91.99.100.173:/srv/bytebox/web/downloads/bytebox-1.0.0-bN.apk
# 4) rsync -az --delete --exclude downloads dist/ root@91.99.100.173:/srv/bytebox/web/
```

**Backend deploy** (build-on-box; migrate-before-binary):
```bash
cd ~/Development/bytebox-api
sqlc generate                 # after editing internal/store/queries/*.sql
rsync -az --delete --exclude='.git' --exclude='tmp' --exclude='bin' ./ root@91.99.100.173:/srv/bytebox/src/
ssh root@91.99.100.173 'cd /srv/bytebox && \
  docker compose build migrate && \
  docker compose run --rm migrate && \
  docker compose up -d --force-recreate api worker && \
  curl -s localhost:8120/healthz'
```
(`migrate` is the service that holds the build context producing `bytebox-api:local`; `api`/`worker` reuse it.)

**iOS (when revisited)** — `cd bytebox-app/ios && fastlane beta` (TestFlight) / `release`. Run
`flutter build ios --config-only --release` first (the Generated.xcconfig versioning gotcha), and
`LANG=en_US.UTF-8` for any `pod install`.

---

## 7. Where the project stands (so Claude can resume)

- **Live & deployed:** full storage product (auth incl. phone-OTP/Google/Apple, files/folders CRUD + dedup +
  trash + search + shares + referrals + backup + 720p streaming) **and** the chat/social spine (1:1 + group
  chat, WebSocket hub, typing, presence, channels public/private + posts + attachments, Telegram-matched UI).
- **Latest ship:** Android APK **1.0.0+7** is live on the website (`/downloads/bytebox-1.0.0-b7.apk`).
- **Active plan:** `~/.claude/plans/we-have-build-an-async-summit.md` — two parallel tracks (finish+ship
  storage, deepen social) + voice/video calls (LiveKit). T1-P0 done; next up T2-0b (contacts/block) and the
  T1-P1 blockers (IAP billing, forgot-password, version gate).
- Full detail is in `claude-memory/project_bytebox.md`.

On the new Mac, point Claude at `~/Development` and it'll pick up from the memory + plan.
