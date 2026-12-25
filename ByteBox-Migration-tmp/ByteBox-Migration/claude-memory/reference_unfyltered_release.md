---
name: reference-unfyltered-release
description: "Unfyltered release pipeline — every credential location, build command, and store-upload procedure"
metadata: 
  node_type: memory
  type: reference
  originSessionId: c2dd7001-1e4d-4a16-a9c1-1585ad5a529f
---

**THE release runbook for Unfyltered builds (use every time):**

**▶ iOS DEPLOY — CURRENT METHOD (2026-06-17; when Nikhil says "deploy the build", DO THIS):**
Fastlane is wired at `~/Development/unfyltered-app/ios/fastlane/` (Fastfile+Appfile). ONE command builds with env/prod.json + auto build number (latest-TestFlight+1 via ASC key) + signs (an Apple **Distribution** cert IS on this Mac now — build 4/5 signed fine, contradicting the older 2026-06-13 note below) + uploads:
- `cd ~/Development/unfyltered-app/ios && fastlane beta`    → TestFlight
- `cd ~/Development/unfyltered-app/ios && fastlane release` → App Store Connect (review submission stays MANUAL: select build + submit in ASC)

**TestFlight "What to Test" — WORKFLOW (added 2026-06-20, per Nikhil): EVERY time he asks to run fastlane (beta), FIRST refresh the changelog, THEN run the lane.** `fastlane beta` auto-reads `ios/fastlane/changelog.txt` and sets it as the build's "What to Test" (wired in the Fastfile via `testflight_changelog`; safe generic fallback if the file is empty). So before running: rewrite `ios/fastlane/changelog.txt` from the latest user-facing changes — check `git log <last-tag-or-TestFlight-build>..HEAD` (last tag = `v1.0.0+1`) — keep it tester-friendly, **no em-dashes, Apple 4.3(b)-safe** (Social-Networking framing, NO dating/singles words — Apple review reads TestFlight notes). The `release` (App Store) lane does NOT use this file; App Store "What's New" is separate and Nikhil edits it in ASC.
Build from `main` = slim v1.0 (App Store line); `develop` = v1.1 full. Deploy = a publish action → run ONLY on Nikhil's explicit "deploy" (that ask IS the authorization). Also runnable hands-off via GitHub Actions (`.github/workflows/ios-release.yml`, manual dispatch / `v*` tag) once the 6 signing secrets are added (ASC_KEY_ID+ASC_ISSUER_ID already set; ASC_KEY_CONTENT + IOS_DIST_CERT_P12/PASSWORD + IOS_PROVISIONING_PROFILE pending — Nikhil adds those, machine→GitHub directly).

**⚠️ THE FOOTGUN (broke uploaded build 3 → "you're offline" on every tab, 2026-06-17):** building/archiving WITHOUT `--dart-define-from-file=env/prod.json` bakes `Env.apiBaseUrl`'s localhost default (`http://localhost:8080`, lib/core/env.dart) → every API call fails. A bare Xcode **Archive** inherits stale/empty dart-defines from Generated.xcconfig. ALWAYS deploy via `fastlane` (forces prod.json) or `flutter build ipa --dart-define-from-file=env/prod.json`. Verify ANY build before it ships: unzip the IPA/.app, then `strings -a <App.framework/App> | grep -c api.unfyltered.com` ≥1 AND `localhost:8080`=0; and `strings -a <Runner> | grep -c buttonPressed:`=0 (the 2.5.1 private-API check — see [[project-unfyltered-v11]]). The current good build is **1.0.0 (4)**.

**▶ XCODE ARCHIVE recipe (verified 2026-06-20 — when Nikhil builds/uploads via Xcode, NOT fastlane; do EVERY time):**
1. Bake prod env into `ios/Flutter/Generated.xcconfig` FIRST: `cd ~/Development/unfyltered-app && flutter build ios --release --no-codesign --dart-define-from-file=env/prod.json`. This writes `DART_DEFINES` (base64) = ENV=prod, API_BASE_URL=https://api.unfyltered.com, META_APP_ID=949004218170279, META_CLIENT_TOKEN, RC_API_KEY_IOS. Verify: `grep '^DART_DEFINES=' ios/Flutter/Generated.xcconfig | cut -d= -f2- | tr ',' '\n' | while read t; do echo "$t" | base64 -d; echo; done`.
2. iOS has a SINGLE `Runner` scheme — **do NOT pass `--flavor` on iOS** (flavors are Android-only; `--flavor prod` errors). "prod" on iOS is purely the dart-define ENV. Single bundle id `com.unfyltered.app`.
3. Open **`ios/Runner.xcworkspace`** (workspace, not `.xcodeproj` — CocoaPods/FBSDK), scheme Runner, destination Any iOS Device (arm64), **Product → Archive** (Release). The Archive `#include`s Generated.xcconfig (via Flutter/Release.xcconfig) so it inherits the baked prod defines.
4. **NEVER run `flutter run` or a dev `flutter build` between the bake (step 1) and the Archive** — it overwrites Generated.xcconfig back to `localhost`+blank-Meta and the archive silently ships broken. If you do, just re-bake.
5. Build number for a manual Xcode archive comes from pubspec `version:` (now `1.0.0+4` → CFBundleVersion 4). ASC rejects a duplicate build number for a version → bump pubspec `version:` then **re-bake** (step 1) before archiving. (fastlane auto-bumps; Xcode does not.)
6. Meta app-events ship **ON** (Info.plist FacebookAutoLogAppEventsEnabled/FacebookAdvertiserIDCollectionEnabled = true; ATT prompt still shown post-launch so IDFA flows when granted). Update ASC **App Privacy** labels to declare tracking (IDFA + usage data for Tracking) — see [[reference_unfyltered_meta]].

**Credentials (all on Nikhil's Mac):**
- Play service account: `~/Downloads/unfyltered-805beda5ab52.json` (unfyltered-app@unfyltered.iam.gserviceaccount.com — publisher access ✓)
- Apple ASC key: `~/Downloads/AuthKey_PA2QJC6K96.p8`, Key ID `PA2QJC6K96`, Issuer ID `b76889b0-eb63-4631-8c3a-b900c2f89e8d`, Team ID `PNQWDPQ48M`
- Android upload keystore: `unfyltered-app/android/keys/upload-keystore.jks` + `key.properties` (gitignored — MUST be backed up; upload-key SHA256 `AC:C4:1D:BB:…:7E`, cert PEM at `android/keys/upload_certificate.pem`)
- RC secret API key: ask Nikhil (project projeb596389); admin token + webhook token live in `/srv/unfyltered/.env`

**STATUS 2026-06-13**: app v1.0.0+3 (glass swipe nav + notification deep-linking) built + signed with upload key. Play version codes 1,2 used → built code **3**. Upload BLOCKED by Google propagation: "upload certificate ... not yet valid because it has been recently reset" (Nikhil reset the upload cert; activation takes hours–1 day). AAB staged at build/app/outputs/bundle/prodRelease/app-prod-release.aab — re-run play_upload.py (track internal) once propagated. iOS: NO Apple Distribution cert on this Mac (only Development certs) → cannot CLI-build a distribution IPA; iOS builds go via Xcode Archive→Distribute (his earlier upload used Xcode managed signing). v2.2 code is committed so his next archive includes it.

**Android release:**
1. `cd unfyltered-app && flutter build appbundle --flavor prod --dart-define-from-file=env/prod.json` (~25 min first build) → `build/app/outputs/bundle/prodRelease/app-prod-release.aab`
2. Upload: `tools/store-setup/.venv/bin/python tools/store-setup/play_upload.py --service-account <sa.json> --package com.unfyltered.app --aab <aab> --track internal`
3. **BLOCKER 2026-06-12**: Play expects upload key SHA1 `DA:C1:59:5D:66:D2:24:DF:08:EC:83:A0:A5:3F:D7:67:F6:25:F6:35` (a FIRST build was uploaded from somewhere unknown — not this Mac's debug key). Fix: Play Console → Setup → App signing → upload-key reset with our PEM, OR find the original key.

**2026-06-14: Play STORE LISTING pushed LIVE** (title "Unfyltered: Meet Real People" + ASO short/full desc, en-US+en-IN) via new `tools/store-setup/push_play_listing.py` (transactional edits API, `--dry-run` abandons the edit; reuses play_setup.get_access_token). ASO copy lives in `tools/store-setup/listing/{play,ios}.json` (Apple 4.3(b)-safe — NO dating/singles terms). **iOS metadata (listing/ios.json) NOT yet pushed** — needs an ASC appStoreVersionLocalizations push when the app version is editable (review-sensitive); name 28/subtitle 26/keywords 98/promo 166 all within limits. Full ASO strategy: `unfyltered-app/docs/ASO-pack.md`.

**Play listing automation** (proven 2026-06-12): edits flow — PUT listings/{en-IN,en-US} (title ≤30 chars!), PATCH details (contact), POST upload/...listings/{lang}/{icon|phoneScreenshots} (PNG body), then :commit. ALL writes must succeed in ONE edit or commit 403s and everything is lost. Product catalog: `play_setup.py` (idempotent). Store screenshots source: `unfyltered-app/store-assets/screenshots/`.

**iOS:** app record id `6779211223` (com.unfyltered.app). **ASC catalog DONE 2026-06-12** via `asc_setup.py --key-file ~/Downloads/AuthKey_PA2QJC6K96.p8 --key-id PA2QJC6K96 --issuer-id b76889b0-eb63-4631-8c3a-b900c2f89e8d --bundle-id com.unfyltered.app` (idempotent). Group `Unfyltered+` id 22153375; subs uf_plus_weekly/monthly/yearly + 3 consumables. ASC API gotchas (all fixed in script): subscriptionPrices need availability created FIRST (else 409 RELATIONSHIP.INVALID); introductoryOffers need `numberOfPeriods` (default 1) AND a `territory` even for FREE_TRIAL → trial looped across all 175 territories; paid intros (weekly ₹49 PAY_AS_YOU_GO, yearly ₹2499 PAY_UP_FRONT) IND-only. Builds: Xcode archive → Organizer (his side).

**iOS RevenueCat page needs TWO different keys (don't confuse them):**
- "In-app purchase key" slot (fixes StoreKit-2 warning) = a NEW **In-App Purchase key type** generated in ASC → Users & Access → Integrations → In-App Purchase tab → downloads `SubscriptionKey_XXX.p8`. NOT the AuthKey.
- "App Store Connect API" slot = the existing `AuthKey_PA2QJC6K96.p8` + Key ID PA2QJC6K96 + Issuer ID b76889b0-eb63-4631-8c3a-b900c2f89e8d.
- Both also need App name "Unfyltered iOS" + Bundle ID com.unfyltered.app filled.

**RC production audit (2026-06-13 via API):** entitlement `plus` ✓, offering `default` is_current ✓, 6 packages ($rc_weekly/monthly/annual + sparks_5/boost_1/boost_5) ✓, 18 products (6 SKUs × iOS/Android/Test) ✓. ~~GAP: iOS keys FALSE~~ **RESOLVED 2026-06-15 (verified via RC API): iOS `app_store_connect_api_key_configured=True` + `subscription_key_configured=True`.** Uploaded the In-App Purchase key `SubscriptionKey_KGAK6D8UB8.p8` (key id KGAK6D8UB8) + ASC API key `AuthKey_PA2QJC6K96.p8` + App-Specific Shared Secret to the RC iOS app. Now: 2 entitlements (plus, gold), offering `default` current, 30 products. Paid Apps Agreement Active. RC project id `projeb596389`; iOS app `app726be761a7`. Only un-verifiable bit = an actual sandbox purchase (device tap). Android SA present. Webhook status not API-readable.

**Console-only (cannot automate):** Play data-safety form, content rating questionnaire, privacy-policy URL field (use https://unfyltered.com/privacy), app category, internal-tester lists; ASC App Privacy labels, age rating; RC dashboard store-credential uploads.

**⚠️ API server deploy = CI on push to `main` (`.github/workflows/ci.yml`): test → golangci-lint → docker → deploy (ssh deploy.sh).** The `deploy` job HARD-DEPENDS on `golangci-lint` passing — a lint failure makes docker+deploy show "in 0s" (SKIPPED) and the server silently keeps the OLD binary. This bit us 2026-06-13: Phase 2 AND the v3.5 contract pushes both had red lint (De Morgan QF1001, SA4000 identical-expr test, unused funcs) → never deployed despite "green-looking" merges. ALWAYS run `golangci-lint run ./...` locally before pushing (install: `go install github.com/golangci/golangci-lint/v2/cmd/golangci-lint@latest`; CI uses `version: latest`, no `.golangci.yml` so it's all-default-linters incl. staticcheck `unused`). For genuinely-unused-but-intentional helpers use `//nolint:unused // reason`. `deploy.sh` (at `/srv/unfyltered/deploy.sh`) auto-runs goose migrations as part of deploy, so a successful deploy = migrations applied (verify with `goose ... version`). Pushing to `main` triggers the auto-mode permission classifier EACH time — needs explicit per-push user OK.
