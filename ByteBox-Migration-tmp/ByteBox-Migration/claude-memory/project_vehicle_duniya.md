---
name: Vehicle Duniya Platform
description: Vehicle Duniya monorepo at ~/Development/vehicle-duniya-platform — Firebase auction platform, currently on feat/pre-live-auction-tab branch (not yet pushed to GitHub)
type: project
originSessionId: 3ee618c4-cf1e-4082-9e50-2cfbedaa88c9
---
**Vehicle Duniya Platform** — multi-app Firebase-backed auction platform. Lives at `~/Development/vehicle-duniya-platform/`.

**Currently on local-only branch `feat/pre-live-auction-tab`** — the active dev branch. GitHub `main` is at `d5ca4ea` (2026-02-21) and is **stale by ~2 months**; latest dev work has not been pushed.

The clone we currently use was sourced from the backup `vehicle-duniya-ecosystem/vehicle-duniya/` (the sibling — the *active* repo). The other backup variant `vehicle_duniya_desktop/` is older and was previously cloned but replaced — its renamed snapshot is preserved at `~/Development/vehicle-duniya-platform-old/`.

**Subprojects (current local names):**

| Path | pubspec / package name | Version | Target | What it is |
|---|---|---|---|---|
| `admin-web/` | `vehicle_duniya_admin` | 2.0.1+3 | **Flutter Web** | Staff admin panel |
| `consumer-app/` | `vehicle_duniya` | **4.1.2+312** | **Flutter mobile** | Buyer app — includes Pre Live tab + paywall sheet |
| `consumer-web/` | `vehicle_duniya_web` | (in progress, started 2026-05-03) | **Flutter Web** | Buyer-facing mobile-web app — exact mirror of consumer-app, NEW Hosting site |
| `shop-owner-app/` | `car_bazaar_admin` | 2.0.1+105 | **Flutter mobile** | Shop-owner app |
| `admin-web/functions/` | (Node.js 20) | — | Firebase Cloud Functions, codebase id `admin` |
| `admin-web/cloudflare-workers/storage-gateway/` | `storage-gateway` | — | Cloudflare Worker at `storage-gateway.vehicle-duniya.workers.dev` |
| `admin-web/cloudflare-proxy/` | — | — | BharatCloud relay Worker |
| `legacy-php-admin/` | (PHP/Laravel) | — | **Legacy** — reference only |

**Local renames (backup → local):**
- `vehicle-duniya/` → `vehicle-duniya-platform/`
- `admin/` → `admin-web/`
- `app/` → `consumer-app/`
- `car_bazaar_admin/` → `shop-owner-app/`
- `OLD ADMIN PANEL CODE/` → `legacy-php-admin/`

**Internal identifiers — UNCHANGED on purpose:** pubspec names, firebase functions codebase id `admin`, Cloudflare Worker name `storage-gateway`. Production contracts.

**Backend:** Firebase project `vehicle-duniya-198e5`. Live admin URL: <https://vehicle-duniya-198e5.web.app>. SDK constraint: Dart `^3.10.3`.

**Running:**
- Admin (web): `cd admin-web && ./run_admin.sh`
- Consumer app (mobile): `cd consumer-app && flutter run`
- Shop-owner app (mobile): `cd shop-owner-app && flutter run`

**Deploying:**
```
cd admin-web
flutter build web --release
firebase deploy --only hosting
firebase deploy --only functions:admin
firebase deploy --only firestore
```

**Local patches not yet committed:**
- Robust upload retry + per-file failure handling in `admin-web/lib/core/services/r2_upload_service.dart` and `admin-web/lib/features/vehicle_auction/presentation/pages/upload_images_page.dart`. Token force-refresh on 401, retry on ClientException, 95 MB pre-flight, per-file try/catch with size logging. Patch saved at `/tmp/upload_fix.patch`.

**Git remotes:**
- `origin` → `https://github.com/netsphereofficial-jpg/vehicle_duniya.git` (real upstream — but `feat/pre-live-auction-tab` not pushed there yet)
- `backup` → `/Volumes/Macintiosh/Backups/2026-04-29/StudioProjects/vehicle-duniya-ecosystem/vehicle-duniya`

How to apply:
- "the admin panel" / "the admin" = `admin-web/` (Flutter Web)
- "the app" = `consumer-app/` (Flutter mobile, buyer side — has Pre Live tab)
- "shop owner app" / "car bazaar" = `shop-owner-app/`
- "Pre Live tab" lives in `consumer-app/lib/features/vehicle_auction/` — check `vehicle_auction_page.dart` for the tab logic, `pre_live_paywall_sheet.dart` for the paywall.
- When invoking firebase CLI, `cd admin-web` first (firebase.json is there).
- For new uploads / migrations, R2 access goes through the `storage-gateway` worker (`/upload`, `/delete`, `/read`).

**consumer-web port — architectural decisions (2026-05-03):**
- Goal: **exact mirror** of consumer-app, all 13 features ported (auth, home, vehicle_auction, property_auction, car_bazaar, bidding, wishlist, profile, notifications, payments, subscription, complaint, more) — not a curated subset.
- Mobile-web first: build at 360px, `flutter_screenutil` `designSize: Size(390, 844)`, center 430px column on neutral bg above 768px.
- Code sharing: **verbatim copy** of `consumer-app/lib/shared/` + `core/constants/` + `core/theme/` into `consumer-web/`. NOT a shared package (would require touching consumer-app pubspec, which is forbidden). Each copied file gets `// Source: consumer-app/lib/<path> — keep in sync` header so divergence is review-visible.
- Same Firebase project (`vehicle-duniya-198e5`); web config already in `consumer-app/lib/firebase_options.dart` web block — reuse verbatim.
- **Hosting topology:** create a NEW Firebase Hosting site (e.g. `vehicle-duniya-consumer`) under the same project. Admin site stays untouched (default site `vehicle-duniya-198e5`). User wants both eventually under custom domain `vehicleduniya.com` (added but `Needs setup` as of 2026-05-03) — admin probably moves to subpath/subdomain, consumer-web on root. Topology TBD; Phase 1 uses auto `*.web.app`.
- **Payment gateway:** EasyBuzz hosted page in new tab (matches mobile). Read deep-link status param on return.
- **Pre-Live tab:** SHIP IT. Same gate as mobile (Platinum lifetime ₹1999, ₹1000 yearly→lifetime upgrade), no rewarded-ad bypass.
- **Sentry:** reuse mobile DSN, `environment: 'consumer-web'`, profiling disabled (mobile-only feature).
- Phasing: 5 phases — scaffold → auth → browse → bidding+payments → notifications+polish. Each phase ends with `flutter analyze` clean + `flutter build web --release` size report + DevTools-mobile screenshot.
- Web-incompatible packages dropped/substituted (curated pubspec, NOT copied from mobile): no `google_mobile_ads`, no `flutter_local_notifications`, no `permission_handler`, no `webview_flutter`, no `paymob_pakistan`, no `geolocator`/`geocoding`, no `hive`/`hive_flutter`, no `android_intent_plus`, no `android_play_install_referrer`, no `easybuzz_service.dart` direct port (will use REST/redirect).
- Local Flutter at `/opt/homebrew/bin/flutter` (3.41.8 stable, Dart 3.11.5) — well above the `^3.10.3` SDK constraint mobile uses.
- **Firestore truth:** consumer-web reads same collections as mobile + admin. Bidding via Cloud Function `placeVehicleBid`/`placePropertyBid` callables, NEVER direct writes to `bids/`. Subscription state is denormalized on `users/{uid}` (`subscriptionStatus`, `subscriptionPlan`, `subscriptionEndDate`); standalone `subscriptions/` collection is legacy.
- Auctions: `auctions/{id}` header + standalone `vehicles/{id}` items (with `auctionId` field). Property side: `property_auctions/{id}` + `properties/{id}`. Bids unified in `bids/` with `type` discriminator.
- **Hard rules:** no edits to consumer-app/admin-web/shop-owner-app/legacy. No new Firebase project. No firestore.rules or indexes changes. No git push or `firebase deploy` without explicit go-ahead.

**Production deploy target — Hetzner CCX33 (decided 2026-05-03):**
- Hostname: ubuntu-32gb-hel1-1 (will rename to vehicleduniya-prod)
- IPv4: 89.167.116.108  IPv6 prefix: 2a01:4f9:c010:8b11::/64
- OS: Ubuntu 24.04.4 LTS, kernel 6.8 x86_64
- Order: CCX33, ID #122936365
- DNS: Cloudflare nameservers set on `vehicleduniya.com`. Root domain + admin subdomain to be added.
- SSH: root@89.167.116.108 from this Mac is keyed (ed25519 host key already accepted on 2026-05-03).
- **Server was fully wiped on 2026-05-03** (Docker stacks `bytebox-*` and `docker-*` + `/opt/jabalpur-computers/` deleted on user instruction).
- **Production layout (multi-project ready):**
  - `/srv/web/<domain>/` — static-site root, one subdir per domain (rsync target)
  - `/srv/apps/<project>/` — non-static apps (docker-compose stacks)
  - `/etc/caddy/Caddyfile` — single host Caddy install, one site block per domain
  - Native Caddy 2 (NOT in Docker), TLS via **Cloudflare Origin Certificate** (15-year, free, only valid behind CF proxy)
  - Cloudflare SSL mode: **Full (strict)**, proxy ON (orange cloud)
- Deploy user: `deploy` (non-root, sudo limited to `systemctl reload caddy`). Local rsync deploys: `rsync -avz --delete build/web/ deploy@vehicleduniya.com:/srv/web/vehicleduniya.com/`.
- Firewall: ufw (22/80/443 only) + fail2ban for SSH.
- consumer-web `flutter build web --release` produces `build/web/` (40 MB total, 1.19 MB gzipped main.dart.js as of full UI port 2026-05-03).

**Desktop landing (added 2026-05-03):**
- Lives at `lib/features/landing/` — `landing_page.dart` + widgets (`landing_hero.dart`, `phone_mockup.dart`, `feature_grid.dart`, `how_it_works.dart`, `landing_footer.dart`) + `pages/root_gate.dart`.
- **Viewport split at 900px:** unauthenticated visitors > 900px see the marketing landing (hero + 3 feature cards + how-it-works + get-the-app + footer). Mobile / authenticated keeps the existing app shell.
- Implementation: `RootGate` is the `/` route's pageBuilder. `routes.dart` redirect was modified to send unauthenticated users from `/splash` to `/` (RootGate) instead of `/login`, and to allow unauthenticated `/`. `MainShell` bypasses its Scaffold/bottom-nav/letterbox wrapping when the route is `/` AND visitor is desktop AND unauthenticated.
- All Login/Signup CTAs route to `/login` — same OTP flow as mobile. Once authenticated, RootGate re-dispatches to mobile HomePage in centered 430px column.
- Deploy command (zero-downtime): `cd consumer-web && flutter build web --release && rsync -avz --delete build/web/ deploy@89.167.116.108:/srv/web/vehicleduniya.com/ && ssh deploy@89.167.116.108 'sudo /bin/systemctl reload caddy'`.

**Auth on web — important:**
- The auth flow does NOT use Firebase Phone Auth (`verifyPhoneNumber`/`signInWithPhoneNumber`). Instead it uses Cloud Function callables: `sendOtp` / `verifyOtp` / `resendOtp` (in `admin-web/functions`) which generate + verify OTPs server-side and return a custom token. Then `signInWithCustomToken` (web-safe) completes the sign-in. **No invisible reCAPTCHA needed on web.** This made Phase 2 a one-liner instead of a refactor.
- Bug fixed 2026-05-03: `consumer-web/lib/features/auth/data/repositories/auth_repository_impl.dart` had `Platform.isAndroid ? 'android' : 'ios'` (from `dart:io`) which throws on web. Replaced with a `_currentPlatform` getter that returns `'web'` when `kIsWeb`, else falls back to the mobile branch. Same pattern needs to apply to any other file that imports `dart:io` and calls `Platform.is*` — current open files: `core/services/r2_upload_service.dart`, `features/auth/presentation/pages/profile_setup_page.dart`, `features/more/presentation/pages/{edit_profile,bank_details,kyc}_page.dart`. They only fire when uploading images / KYC docs, so login works without fixing them, but they'll need the same `kIsWeb` guard before those flows are tested.
- Test phone (per user, 2026-05-03): `+918349337625` with code `0000` — whitelisted in Firebase Console → Authentication → Phone numbers for testing. The Cloud Function recognizes this number and returns a valid custom token without dispatching SMS.

**Image-upload web port (2026-05-03):**
- `r2_upload_service.dart` no longer imports `dart:io` and the `uploadFile(File)` method has been removed. **Use `uploadBytes(bytes: ..., path: ..., contentType: ...)` everywhere.**
- All four upload pages (`profile_setup_page.dart`, `edit_profile_page.dart`, `kyc_page.dart`, `bank_details_page.dart`) now store picked images as `Uint8List` (was `File?`), display previews via `Image.memory(bytes)` (was `Image.file(file)`), and read picker bytes via `pickedFile.readAsBytes()` (XFile API, works on web AND mobile). The `setState` callback can't be async, so the pattern is:
  ```dart
  if (pickedFile != null) {
    final bytes = await pickedFile.readAsBytes();
    if (!mounted) return;
    setState(() { _xxx = bytes; });
  }
  ```
- `permission_handler` was never imported by these pages — `image_picker` on web opens the native file picker without any permission API. Camera-mode picks may need browser camera permission, gallery-mode picks don't.
- Storage-gateway Cloudflare Worker at `admin-web/cloudflare-workers/storage-gateway/src/index.js` already returns `Access-Control-Allow-Origin: *` on ALL responses (preflight, public reads, uploads, etc.), so CORS won't be a problem for image display from the worker URL. If a vehicle/auction image fails to display on web, check whether the URL points somewhere OTHER than `https://storage-gateway.vehicle-duniya.workers.dev/...` (e.g., a raw `pub-xxx.r2.dev` URL won't have CORS unless configured separately on the bucket).

**App Store / Play Store submission materials (consumer-app, 2026-05-04):**
- Production folder at `~/Desktop/VehicleDuniya-Production/` — full set: 00-README, 01-screenshots (HOW-TO-CAPTURE only — see blocker below), 02-logo (icon + brand marks), 03-app-store-metadata (9 files: name, description, promo, keywords, categories, age-rating, privacy labels, URLs, what's-new, app-review-info), 04-build-info (4 files), 05-checklists (pre-submit + testflight + post-launch), 06-play-store-metadata.
- **🚨 Firebase iOS bundle ID mismatch bug** found 2026-05-04:
  - `lib/firebase_options.dart` has `iosBundleId: 'com.vehicleduniya.vehicleDuniya'` (camelCase)
  - Xcode `PRODUCT_BUNDLE_IDENTIFIER` is `com.vehicleduniya.vehicle`
  - On simulator, Firebase init fails (`[I-COR000005] No app has been configured yet`, `[I-COR000008] Bundle ID is inconsistent`), Sentry's appRunner never reaches `runApp`, app stays on white LaunchScreen forever. Same will happen on TestFlight/App Store unless fixed.
  - Fix options documented in `~/Desktop/VehicleDuniya-Production/01-screenshots/HOW-TO-CAPTURE.md` — pick A (edit firebase_options.dart to match Xcode bundle ID + add new GoogleService-Info.plist), B (change Xcode bundle ID to match Firebase), or C (re-run `flutterfire configure`). Also: `GoogleService-Info.plist` exists at `ios/Runner/GoogleService-Info.plist` but is NOT added to the Runner Xcode target — this is independent of the bundle-ID issue but compounds it.
- **Subscription billing — Apple Guideline 3.1.1 risk:** Premium currently bills via Razorpay/PayU (non-StoreKit). Apple may reject because digital goods consumed in-app must use StoreKit. Decision required pre-submit; details in `04-build-info/capabilities-and-entitlements.md`.
- iOS bundle/version: `com.vehicleduniya.vehicle`, marketing 4.1.1, build 311. App is universal (iPhone + iPad). Min iOS 14.0.

**Email — vehicleduniya.com (re-confirmed 2026-05-04):**
- **Email backend = Google Workspace** (NOT BigRock free email or MailHostBox, despite BigRock dashboard showing "FREE EMAIL active 2 Email Accounts"). MX = aspmx.l.google.com (priority 1) + alt1/alt2.aspmx.l.google.com (priority 5) + alt3/alt4.aspmx.l.google.com (priority 10).
- 5 MailHostBox CNAMEs (`webmail/imap/pop/dav/smtp.vehicleduniya.com` → `us[2-3].*.mailhostbox.com`) are leftover for the BigRock free mailboxes. Receiving uses Google MX.
- DKIM selector: `20190408._domainkey` (RSA, MailHostBox-signed). SPF: `v=spf1 redirect=_spf.mailhostbox.com` (note: this is MailHostBox SPF even though MX = Google — preserved from original config; sending alignment may be off but receiving works).
- Cloudflare zone for `vehicleduniya.com` is on the `Vehicleduniyanew@gmail.com` account (zone id `67827bb79ae52199e2a64c332d1e245e`). NS = aurora/kevin.ns.cloudflare.com. **Always set MX/CNAME/TXT to DNS-only (grey cloud)** — Cloudflare proxy doesn't route SMTP and will silently break mail.
- BigRock registrar account: `myorders.bigrock.in`, customer = Bhanu Pratap Singh, Order ID 86399119, expires 2027-03-31.
- 2026-05-03 the Cloudflare account was migrated and only A records (root + www → 89.167.116.108, proxied) carried over. Other 14 records (5 MX + 5 CNAME + 4 TXT) were re-added 2026-05-04 via the v4 API. The reference BIND zone file is on the user's Desktop at `~/Desktop/vehicleduniya.com.zone`.
- "Why is mail not arriving" debug starts with `dig MX vehicleduniya.com +short` — should return all 5 google MX. If empty, NS or zone records have drifted again.

**Session 2026-05-22 — Meta Portal, perf refactor, image pipeline:**

- **OTOBIDS / Meta Portal = `metaportal.in`** (run by OTOBIDS Pvt Ltd). This is the SAME platform the existing "Meta" bid integration already targets — not a new one. Bids forward via PHP proxies on the Hetzner box (`/srv/apps/vd-api/firebase/meta-bid.php` + `meta-highest-bid.php`, served by Caddy `handle_path /api/firebase/*` → PHP-FPM 8.3). Deployed proxies are DIVERGENT from the repo copies in `admin-web/docs/` (repo copies are stale/reference-only — live `meta-bid.php` calls `/insertBid`, repo says `/submitBid`). Live highest-bid endpoint is `meta-highest-bid.php` (takes `authKey` in body), NOT `meta-get-bid.php` (vestigial).
- **`TLA` organizer (Tatkal Loan Auctions)** added to the Meta flow: `META_ORGANIZERS` in `consumer-app/functions/src/services/metaApi.ts` + `$META_API_KEYS` in the live `meta-bid.php` (key `f175ecb5ec2ccff47c5591cc44021878`). Cloud Functions for the `app` codebase deploy from `consumer-app/` (`firebase deploy --only functions:app`); the `admin` codebase deploys from `admin-web/`. **Gotcha:** bulk `functions:app` deploy hits "Invalid source token" CLI timeouts — deploy in ≤10-function batches.
- **Admin referral page** (`admin-web/lib/features/referral_link/`) — added a calendar date-range filter (client-side, mirrors the existing status filter). Deployed.
- **Vehicle Bids/Auctions performance** — converted the Auctions page off the unbounded `watchAuctions()` stream to bounded 100-row `getAuctionsPaginated` + Load More + server-side name search (`searchAuctionsByName`, prefix query; new `auctions (status,name)` composite index deployed). Bids: removed the date-range drain loop + `getAllVehicleBidsFast` full-collection path. **Auctions status filter DRAINS all matching pages** (user wanted "select filter → show everything, even if slow"); client `_filterAuctions` skips the `effectiveStatus` re-filter when an explicit status is selected (server already filtered). admin-web redeployed.
- **Vehicle image pipeline** — Meta/partner auctions deliver photos as ZIP/archive URLs (`ops.adroitauto.in/download_case_images`, `inspection.gaadi.com/image_zip`, BharatCloud, Google Drive). Cloud Function **`processVehicleImages`** (`admin-web/functions/index.js`, asia-south1, HTTP, public) downloads+unzips+re-hosts to R2 `storage-gateway`, rewrites the vehicle `images` field. Auto-trigger: batch creation (`_onCreateAllAuctionGroups`) + now single-auction creation (`_onCreateAuction`, added this session) both call `_processVehicleImagesInBackground` (client-side). NEW server-side backstop: scheduled function **`sweepUnprocessedVehicleImages`** (asia-south1, every 30 min) — finds live/upcoming auctions with un-processed ZIP URLs and re-runs processing; caps at `imageSweepAttempts >= 5` per auction so it never hammers permanently-broken sources. Manual "Start Processing" button (`auction_detail_page.dart` → `ReprocessVehicleImagesRequested`) stays uncapped.
- **🚨 TATKAL LOAN image problem (Meta event 2058, 20 auctions, 542 vehicles):** all vehicles were imported with ONE shared Google Drive **folder** link (`1wA-B49PhgIFgHvFIcw5PIjoEL4YtE9BZ`) instead of per-vehicle images. **Resolved: 199 vehicles** whose `contractNo` is a plain 7-digit number matching the folder's `<7digit> (n).jpg` filenames were recovered 2026-05-22 (rewrote `images` → Drive file URLs → `processVehicleImages` re-hosted to R2; vehicle docs carry an `imagesRecoveredFrom` marker). **Still broken: 343 vehicles** with `T…`-format `contractNo` — their images are NOT in that folder (checked contractNo/rcNo/chassisNo/engineNo). The proper source (Meta API `getAllAuctionListByEventId/2058`) returns **`401 non-whitelisted IP`** even from 89.167.116.108 — OTOBIDS must whitelist that IP for the platform APIs, or supply a corrected per-vehicle image export. No "Manba Finance" auction exists (team likely means Manappuram, which is healthy).
- **Firebase service-account key** for vehicle-duniya-198e5 is at `~/Downloads/vehicle-duniya-198e5-firebase-adminsdk-fbsvc-a39acd4c5c.json` AND committed in-repo at `assistant-service/data/service-account.json` (⚠️ in-repo key is a leak risk — should be gitignored/removed). Useful for read-only Firestore diagnostics via a temp `firebase-admin` node script run from `admin-web/functions/`.

**Session 2026-06-10/11 — Admin v2 rebuild (Go + React) + load-test data migration:**
- **NEW high-performance admin** replacing the 44MB Flutter-Web `admin-web/`. Two new monorepo dirs, branch `feat/admin-v2-go-react`:
  - `admin-api/` — Go (chi, net/http), Firebase Admin SDK. Core design: ONE process holds **singleton Firestore snapshot listeners + in-memory mirrors (Tier A)** + TTL/singleflight list caches + LRU doc caches (Tier B) + count()/sum() aggregations (Tier C), serving N admin browsers via REST + **SSE** (`/api/admin/v1/events`). This is the billing fix — replaces every browser opening its own listeners. JSON envelope `{data,error,meta}`, cursor pagination, `internal/auth` verifies Firebase ID tokens (sign_in_provider must be `password`) with explicit **`SUPER_ADMIN_EMAILS` allowlist** (replaces the unsafe "no staff_members doc == super admin" convention). 35 permission keys string-identical to `admin-web/.../permissions.dart`. Pipelines ported from admin functions: Excel vehicle import (excelize, Tata/L&T col maps, Indian dates), image→R2 (disintegration/imaging), exports (excelize+maroto). `FIRESTORE_DATABASE` env points it at a named DB.
  - `admin-ui/` — Vite+React+TS, TanStack Router/Query/Table, Tailwind v4, shadcn-style. Firebase JS for sign-in ONLY (~130KB initial vs 44MB). All 13 sidebar groups / ~50 routes at parity. `.env.development` has `VITE_AUTH_EMULATOR=1`.
  - **Built + verified P0–P4** (auth/shell, dashboard, vehicle auctions+bids+users, Excel/image/export pipelines + auction sub-pages, property/KYC/bank/analytics/car-bazaar, staff+roles+content/config/broadcast). Verified end-to-end against the Firebase emulator with a Go seeder (`cmd/seed`). **Gaps:** notification *campaign builder* + app-config *organizers* editor UI (both have backends/broadcast covering the common case); P-Q consumer-app billing patches NOT yet applied; P5 cutover (relocate Easebuzz fns, port `updateAuctionStatuses` cron, tighten rules, decommission old admin) NOT executed.
- **CONTEXT GOTCHA:** `approveBid`/`rejectBid` live in CONSUMER functions (`consumer-app/functions/src/index.ts`) and authorize via `users.role`; the `admin` functions codebase (`admin-web/functions/index.js`) contains **payment-critical** `generatePaymentHash`/`easebuzzWebhook`/`checkPaymentStatus` + the `updateAuctionStatuses` cron — these MUST NOT be deleted when retiring the old admin. KYC in the old admin is read-only (no approve/reject). Car-bazaar listings collection is `car_bazaar` (NOT `car_bazaar_listings`). Property bids are in unified `bids` (type=property); `property_bids`/`property_surveys` collections don't exist in prod. Roles collection is `roles`, staff is `staff_members`.
- **Load-test data:** managed `gcloud firestore export` of prod `(default)` → `gs://vd198e5-fsexport-loadtest/loadtest-snapshot` (31 business collections, ~1.05M docs, SKIPS activity_log/notifications/otp_*/security_logs) → imported into an **isolated named DB `loadtest`** in the same project (NOT the emulator — emulator can't hold 866k users, goes unresponsive). admin-api points at it via `FIRESTORE_DATABASE=loadtest`. Deploy: `admin-api/deploy/loadtest/provision.sh` creates a dedicated minimal SA (`admin-api-loadtest@…`, datastore.user+firebaseauth.admin) + `loadtest-admin@vehicleduniya.com` auth account + ships to Hetzner `/srv/apps/vd-loadtest` (compose, 127.0.0.1:8091). Prod data counts: 866k users, 72k bids, 68k vehicles, 5.7k auctions, 2k KYC, 288 bank.
- **Hetzner `vehicleduniya-prod` (89.167.116.108): 30GB RAM, 8 cores, 209GB free, Docker 29 + compose v5, `deploy` user in docker group, no passwordless sudo, no gcloud.** Caddy snippet for `admin.vehicleduniya.com` + `admin-loadtest.vehicleduniya.com` at `admin-api/deploy/Caddyfile.snippet` (SSE needs `flush_interval -1`).
