I'll apply the corrections to the verification report. Let me work through each correction systematically and output the final polished markdown.

# ByteBox §1–8 Verification Report

*Generated 2026-06-17. Verdicts backed by source inspection, live-API probes against the deployed backend, and unit-test runs (Go + Flutter).*

---

## 1. Headline Verdict

| § | Section | Status | Single most important gap |
|---|---------|--------|---------------------------|
| §1 | Splash | 🟡 partial | Only logo + auto-login token verify are real; version/force-update, server-status, and settings-load checks are **falsified** (no code) |
| §2 | Auth | 🟡 partial | Backend is strong and live; the **client UI is missing Google button, forgot-password, and hides phone auth** — and forgot-password has no backend at all |
| §3 | Profile | 🟡 partial | Core profile + change-password + sessions are real & live; **remove-avatar is coded backend-only (404 live) with no client method**; no username concept |
| §4 | Home | 🟡 partial | Storage card + upload + backup + recent-uploaded are real; **upload-folder, scan-document, recently-downloaded, recent-shared are entirely absent** |
| §5 | File Upload | ❌ largely missing | **Batch upload, folder upload, chunked/resumable, background, queue/pause/resume/retry all absent.** Only single-file direct upload + dedup ship |
| §6 | File Manager | 🟡 partial | Single-file backend ops are excellent & live; **sorting is a stub ("coming soon"), open-file/preview/multi-select/bulk are coded-but-unshipped, no view-details panel** |
| §7 | Folder Mgmt | 🟡 partial | create/rename/delete/move/nesting are real & live; **copy-folder, share-folder, color, icons, statistics all missing** |
| §8 | Video + Encrypted Share | 🟡 partial | Range streaming + share tokens are real & live; **no quality ladder (1 rung, 720p only), no subtitles, no server playback history; "encrypted link" is NOT end-to-end encrypted** |

**Blunt truth.** The **backend is the strong half of this product** and most of it is genuinely deployed and live: auth (email/OTP/Google verification/refresh-rotation/multi-device sessions), file CRUD, soft-delete/trash, copy-by-refcount, content-addressed dedup, range video streaming, and a real password-gated/expiring/revocable share system all work against the live API. The sections that look thinner than they read are everything **client-facing and everything "advanced upload."** §5 is the weakest by far — multiple/batch upload, folder upload, and resumable/background/queue uploads simply do not exist in either tier. §8 oversells itself: there is exactly **one transcode rung (720p)**, no ABR, no subtitles, no server-side history, and the "encrypted share link" is a capability URL, **not content encryption**. Several genuinely-good recent features (audio player, image rotate, open-file viewers, multi-select, bulk actions, the create-folder button, the whole this-session player) are **coded in source but not in a shipped build**, and migration 0005 (`app` file kind) + remove-avatar + folder-share enumeration are **coded but not deployed live** — proven by `.apk → kind:'other'` and `POST /me/avatar/remove → 404` on the live server.

**The three truth-states** used throughout this report:
- **Source** — code exists in the repo (may not be deployed or shipped).
- **Live** — verified working against the **deployed** backend via curl. *(Applies only to features with a backend dimension; pure client-UI behavior is never "Live.")*
- **Build** — present in a **shipped app build** a user can run today.

Several features are Source-only on one tier: e.g. phone OTP is **Live** (backend) but not in any **Build** (client hides it); remove-avatar is **Source** (backend) but not **Live** and not in any client method.

**Deployment boundary observed live:** migration 0004 (referral/storage features) appears deployed (inferred from a referral side-effect at register, not directly probed), while migration **0005 (`app` kind) is confirmed NOT deployed** (live `.apk` upload → `kind:'other'`). Treat 0004-deployed as inferred, 0005-not-deployed as directly observed.

---

## 2. Per-Section Tables

### §1 — Splash

| Sub-feature | Verdict | Truth-state | Evidence |
|---|---|---|---|
| App logo on splash | ✅ | Source + Build | `main.dart:185-215` `_Splash` renders 64×64 gradient tile + "ByteBox" wordmark. Generic icon (`Icons.inventory_2_rounded`), **not** a brand asset image |
| Version / force-update check | ❌ | — | **Falsified.** No `package_info_plus`/`in_app_update`/`upgrader`/`remote_config` dep; no version compare. `main.dart:134-182` |
| Server status check | ❌ | — | **Falsified.** App never calls `/healthz` or `/readyz` on startup. (Endpoints exist & live — `/healthz {db:up}` 200 — but app never consults them; this is "un-consulted," not "endpoint missing.") `router.go:51-63` |
| Auto-login token verification | ✅ | Source + **Live** | Real & deployed. `session.dart:29-41`: no token→Login; else `/me`→Home; error clears tokens→Login. **Live: `/me` Bearer→200, no-auth→401**, transparent refresh on 401 |
| Load user settings | ❌ | — | **Falsified as a distinct step.** Only `onboarding.seen` + `consent.accepted` bools read from secure storage. No settings payload. `main.dart:134-144` |

### §2 — Auth

**UI**

| Sub-feature | Verdict | Truth-state | Evidence |
|---|---|---|---|
| Email input | ✅ | Source | `auth_screen.dart:302-309` email TextField |
| Phone input | 🟡 | Source (gated OFF) | `auth_screen.dart:42` `bool get _phoneAuthEnabled => false` — tabs/field never render. **Effectively absent to users** |
| Password show/hide toggle | ✅ | Source | `auth_screen.dart:316-329` `_obscure` toggle |
| Login button | ✅ | Source | `auth_screen.dart:343-347` GradientButton → `_submitEmail` |
| **Google login button** | ❌ | — | **Falsified.** No Google widget. `google_sign_in ^7.2.0` in pubspec + `ApiClient.googleAuth()` exist but **nothing calls them** — plumbing without a button |
| Signup button | 🟡 | Source | Not a dedicated button — inline toggle `_isRegister` reuses "Continue". `auth_screen.dart:349-376` |
| **Forgot-password button** | ❌ | — | **Falsified.** No UI and no backend endpoint. grep forgot/reset in `lib/features/auth` = none |

**Functions**

| Sub-feature | Verdict | Truth-state | Evidence |
|---|---|---|---|
| Login via email | ✅ | Source + **Live** | bcrypt creds. **Live: valid→200, wrong pw→401 `bad_credentials`.** `auth_handlers.go:95-110` |
| Login via phone (OTP) | 🟡 | **Live** backend, no Build | Backend works (request→`{sent:true}` 200; 30s cooldown→429; wrong→401). **MSG91 delivery unconfirmed; app hides phone auth.** Users cannot phone-login in any build |
| Google authentication | 🟡 | **Live** backend, no client | Real work, not a stub: garbage token→**401 `bad_google_token`** (hits Google tokeninfo + audience). Unusable e2e — no client button. `social.go:40-71` |
| OTP verification | ✅ | Source + **Live** | Redis 5-min TTL, consumed on success, wrong/expired→401. Auto-provisions phone-only user. `otp.go:82-95` |
| Forgot password / reset | ❌ | — | **Falsified — 7 live probes, all 404.** No handler, route, or email-reset. (Authed change-password at `/me/password` is **not** a reset flow.) |
| Device verification | ❌ | — | **Falsified.** `POST /devices` only upserts an FCM push token — no verify/trust/challenge. **NOTE:** this is a *different* device concept from §3's session/user-agent tracking — do not conflate. `devices_handlers.go:13` |
| Multi-device login | ✅ | Source + **Live** | Each login mints independent refresh row; `/me/sessions` lists; revoke one/all. **Live: 2 concurrent sessions listed** |

**Backend**

| Sub-feature | Verdict | Truth-state | Evidence |
|---|---|---|---|
| Validate credentials | ✅ | Source + **Live** | bcrypt via `auth.CheckPassword`; null-hash guard for social/OTP-only. Live valid→200/invalid→401 |
| Access token | ✅ | Source + **Live** | HS256 JWT, iss=bytebox, exp 86400s. Decoded live token confirms claims |
| Refresh token | ✅ | Source + **Live** | Opaque 32-byte, sha256-hashed, rotated each refresh. **Live: reuse old→401, after logout→401** |
| Store device info | 🟡 | Source + **Live** (shallow) | **Only User-Agent persisted.** No IP, device-id/fingerprint, OS/app-version. `auth_handlers.go:29` |
| Save login history | 🟡 | Source + **Live** (UA-only, not a real history) | **No login-history feature exists.** `refresh_tokens` only incidentally records UA + created_at — it is not a login-history/audit table. No failed-login records, no IP. Do **not** read this as "login history is live." |

**Schema** (`migrations/0001_core.sql`)

| Spec field | Verdict | ByteBox equivalent | Evidence |
|---|---|---|---|
| id | ✅ | `users.id` UUID PK | `0001:26` |
| **username** | ❌ | none — uses `display_name` (not unique) | `0001:30` |
| email | ✅ | `email` TEXT UNIQUE nullable | `0001:27` |
| phone | ✅ | `phone` TEXT UNIQUE nullable | `0001:28` |
| password_hash | ✅ | `password_hash` nullable | `0001:29` |
| profile_picture | ✅ | `avatar_url` + `avatar_blob`(deduped, 0004) | `0001:31`, `0004:14` |
| storage_limit | ✅ | `quota_bytes` BIGINT default 1 TiB. Live `/me`: 1099511627776 | `0001:33` |
| storage_used | ✅ | `used_bytes` BIGINT default 0. Live `/me`: 0 | `0001:34` |
| account_type | ✅ | `plan` → plans(free\|premium). Live `/me`: free | `0001:32` |
| referral_code | ✅ (0004 inferred-deployed) | `referral_code` UNIQUE + `referred_by` + referrals table (0004). Deployment **inferred** from a referral side-effect at register, not directly probed | `0004:11-13` |
| created_at | ✅ | `created_at` timestamptz. Live exposed | `0001:39` |
| updated_at | 🟡 | Column exists but **not surfaced** by `/me`/`userJSON()` | `0001:40`; live response omits it |

### §3 — Profile

| Sub-feature | Verdict | Truth-state | Evidence |
|---|---|---|---|
| Display name shown | ✅ | Source + **Live** | `account_screen.dart:200`, `home_widgets.dart:103`. Live `/me`→`display_name` |
| Email shown | ✅ | Source + **Live** | `account_screen.dart:154,210`; falls back to phone if empty |
| Phone shown | 🟡 | Source + **Live** | Parsed + used only as email **fallback line**; no dedicated phone row. Live `/me`→phone:null |
| Username | ❌ | — | Not a concept in ByteBox; only display_name. Spec item does not exist |
| Profile picture (avatar) | ✅ | Source + **Live** | `account_screen.dart:171-179` CachedNetworkImage. Public `/users/{id}/avatar` 200, image/png |
| Storage usage shown | ✅ | Source + **Live** | `account_screen.dart:299-342` `_StorageCard` (used/quota + %) |
| Membership/plan status | ✅ | Source + **Live** | `account_screen.dart:223-249` `_PlanChip`. Live plan=free→"Free plan" chip |
| **Edit profile** (display name) | ✅ | Source + **Live** | PATCH `/me`. **Live→200, display_name updated.** Also accepts avatar_url directly (UI only sends name) |
| **Change password** | ✅ | Source + **Live** | POST `/me/password`. **Live: wrong→401, correct→204, <8 chars→400** |
| Upload/change avatar | ✅ | Source + **Live** | POST `/me/avatar` (multipart). **Live→200, deduped blob, not charged to quota; non-image→400** |
| **Remove avatar** | 🟡 | **Source backend-only** | `handleRemoveAvatar` + route exist in source, but **`POST /me/avatar/remove`→404 live (NOT DEPLOYED)** and **no client method/UI** — also not in Build |
| View login sessions | ✅ | Source + **Live** | GET `/me/sessions`→200, `{id,user_agent,created_at,expires_at}` |
| Revoke session / all | 🟡 | Source + **Live** (with gotcha) | DELETE `/me/sessions/{id}`→204, count 1→0 works. **Gotcha:** a 2nd login did **not** create a 2nd session row (sessions appear upserted/keyed), so "Sign out of all devices" (shown only when `len>1`) may rarely render — partly inoperative as a multi-device control |
| Logout | ✅ | Source + **Live** | Client-side session clear |

### §4 — Home

| Sub-feature | Verdict | Truth-state | Evidence |
|---|---|---|---|
| Total + used storage | ✅ | Source + **Live** | `home_widgets.dart:258-312` StorageCard |
| Available storage | 🟡 | Source + **Live** (derived) | Shows "{used} used" + "{pct}% of {total}"; **no explicit available/free number** displayed. Derivable but not labeled |
| Backend accounting (used=Σfiles, remaining=total-used) | ✅ | Source + **Live** | **Live: used 0→100 after a 100-byte upload; avatars NOT charged** |
| Quick action: Upload file | ✅ | Source + **Live** | POST `/uploads/direct`→201. Sheet offers Photo/Video/Camera/Files |
| **Quick action: Upload folder** | ❌ | — | **No `getDirectoryPath`/dir picker anywhere.** "Files" = single-file picker |
| Quick action: Create folder | 🟡 | Source + **Live** | POST `/folders` live, but **NOT a Home quick-action** — lives on Files screen app bar |
| **Quick action: Scan document** | ❌ | — | No scanner. ("scan" only = camera-roll backup scanning) |
| Quick action: Backup photos | ✅ | Source + **Live** (endpoint live; backup flow inferred) | `BackupScreen` scans camera roll, uses `/uploads` pipeline. The `/uploads` endpoint is directly verified live (201); the **backup feature itself was not probed end-to-end** — its "Live" rests on shared-pipeline inference |
| Recent: recently uploaded | ✅ | Source + **Live** | GET `/files/recent`, ORDER BY created_at DESC |
| **Recent: recently downloaded** | ❌ | — | No `last_downloaded_at` column / download-recency query |
| **Recent: recently shared** | ❌ | — | No recent-shared feed. Shares exist but no recency list |
| Migration 0005 `app` file kind | 🟡 | **Source, NOT Live** | 0005 adds 'app' to kind CHECK; **live `.apk` upload→kind:'other'** confirms NOT deployed |

### §5 — File Upload *(batch + folder focus)*

| Sub-feature | Verdict | Truth-state | Evidence |
|---|---|---|---|
| Single file upload (direct multipart) | ✅ | Source + **Live** | POST `/uploads/direct`→201, kind=doc. Fully working e2e against live API. *(Backend Live verified; "shipped-in-Build" not independently confirmable from this evidence — app dir has no git history, so Build status is unverified, not asserted.)* |
| **Batch / multiple-file upload** | ❌ | — | `pickFiles()` has **no `allowMultiple`**, uses `.single.path`; backend takes only first `file` part then `break`. **Live: 2 parts→1 row; `/uploads/batch`→404** |
| **Folder (directory) upload** | ❌ | — | **No directory picker anywhere.** `createFolderFlow`+POST `/folders` create an **empty** folder only. `/uploads/folder`→404 |
| Content-addressed dedup | ✅ | Source + **Live** | Re-upload identical bytes→201 `deduped:true`. Instant-upload probe `/uploads/probe` routed |
| Drag-and-drop upload | ❌ | — | No `DropTarget`/`desktop_drop`. Mobile-first, 2×2 source-grid sheet only |
| Background upload | ❌ | — | No `workmanager`/`background_downloader`. Even photo-backup is foreground-only ("background WorkManager is a later phase") |
| Chunked / resumable (tus) | ❌ | Source stub only | `upload_sessions` DDL + `TusID`/`OffsetBytes` modeled but **0 queries, 0 handlers**. PATCH→405, `/uploads/chunk`→404, `/uploads/tus`→404 |
| Queue / retry / pause / resume (file upload) | ❌ | — | Sheet has only `_uploading` bool + progress bar. Pause/resume/retry exist **only** in photo-backup controller — do not conflate |
| Upload progress states | 🟡 | Source only | uploading/completed/failed surfaced; **no pending/paused.** In source, not in a Build |
| Classify images (jpg/png/webp/gif) | ✅ | Source + **Live** | `t.png`→image. jpg/png/gif/heic/webp/bmp/tiff mapped |
| Classify videos (mp4/mkv/mov/avi) | ✅ | Source + **Live** | `t.mp4`→video, status=processing |
| Classify docs (pdf/docx/xlsx/pptx) | ✅ | Source + **Live** | All four + pdf/txt/md/csv mapped |
| Classify archives (zip/rar/7z) | ✅ | Source + **Live** | `t.zip`→archive |
| Classify apps (apk/exe → 'app') | 🟡 | **Source, NOT Live, NOT Build** | Double gap: 0005 undeployed (live→'other') **and** Dart `FileKind` enum has no 'app' (maps apk→other even after deploy) |

### §6 — File Manager

| Sub-feature | Verdict | Truth-state | Evidence |
|---|---|---|---|
| File info (name/size/type/dates) | 🟡 | Source + **Live** (partial) | `fileJSON` returns name/size/kind/created_at/updated_at; row shows size + created_at. **Spec asks for last-modified date, but the row UI surfaces `created_at`, NOT `updated_at`** — the last-modified half is not displayed |
| Open file (kind-aware viewers) | 🟡 | **Source, not Build** | Branches video/image/audio/else. Pure client-UI, **no live-API dimension** — not "Live." Audio player + image-rotate viewer are this-session source, **not in a shipped build** |
| Download file | ✅ | Source + **Live** | GET `/files/{id}/content` (range), wired |
| Rename file | ✅ | Source + **Live** | PATCH `/files/{id}`→200 |
| Move file (folder/root) | ✅ | Source + **Live** | PATCH `{folder_id}`→200 |
| Copy file (refcount, quota-charged) | ✅ | Source + **Live** | POST `/files/{id}/copy`→201, name=" (copy)" |
| Delete file (soft → recycle bin) | ✅ | Source + **Live** | DELETE→204; appears in `/files/trash` |
| Favorite / star | ✅ | Source + **Live** | PATCH `/files/{id}/star`→200 `{starred:true}` |
| Share file (link, password/expiry) | ✅ | Source + **Live** | POST `/shares`→201 url; GET `/shares/{token}`→metadata |
| **View details panel** | 🟡 | Source + **Live** | **No explicit details view/action** — metadata only inline on row |
| File preview (image rotate+zoom, video, teaser) | 🟡 | **Source, not Build** (teaser part Live) | Image rotate+zoom viewer is this-session source, **not in a shipped build**; client preview is **not a live-API feature**. Only the share-teaser/poster URL sub-part is Live |
| **File sorting** | ❌ | — | **Stub: Sort button→`SnackBar('Sorting coming soon')`.** Listings hardcode ORDER BY created_at DESC; `?sort=name` ignored live |
| File filtering (by kind) | ✅ | Source + **Live** | `_Filter` enum + live category counts + chips; search has kind/date/size facets |
| **Multi-selection** | 🟡 | **Source, not Build** | `_selectMode`/`_selected` + checkbox tiles. Built this session, unshipped |
| **Bulk actions (move/delete)** | 🟡 | **Source, not Build** | `_bulkDelete`/`_bulkMove`. **No bulk copy/share**; per-id loop, no atomic endpoint |

### §7 — Folder Management

| Sub-feature | Verdict | Truth-state | Evidence |
|---|---|---|---|
| Create | ✅ | Source + **Live** | POST `/folders`→201 (backend live; create-UI button this-session source) |
| Rename | ✅ | Source + **Live** | PATCH `/folders/{id}`→200 |
| Delete (recurses subtree → bin) | ✅ | Source + **Live** | DELETE→204, BFS subtree collect |
| Move (reparent, cycle-guarded) | ✅ | Source + **Live** | **Live: move into own subtree→400 `invalid_move` (guard works)** |
| **Copy folder** | ❌ | — | No `/folders/{id}/copy` route/handler/client method. Files have copy; folders don't |
| **Share folder** | ❌ | — | `handleCreateShare` create-body struct (`shares_handlers.go:23`) has **only `FileID`** — no `folder_id` field — so `{folder_id}`→**400 'valid file_id required'**. The *view* side (lines 151-158) **does** enumerate folder children (`ListSharedSubfolders`/`ListSharedFolderFiles`), but that path is coded-not-deployed and unreachable because creation is impossible. **Net: non-functional** |
| Unlimited nested folders | ✅ | Source + **Live** | `parent_id` self-FK; recursive FolderScreen. L2 under L1→201. No depth cap (defensive 256/10000 walk caps) |
| **Folder color** | ❌ | — | No color column; folderJSON returns none |
| **Folder icons** | ❌ | — | No icon column; hardcoded `Icons.folder_rounded` |
| **Folder statistics** | ❌ | — | No counts/size; subtitle is literal "Folder" |

### §8 — Video Streaming + Encrypted Share

| Sub-feature | Verdict | Truth-state | Evidence |
|---|---|---|---|
| Online streaming (range/seek) | ✅ | Source + **Live** | **Live: Range bytes=0-99→206, accept-ranges, content-range 0-99/20000; mid-range 10000-10099 also 206.** Single-quality; serves stream.mp4 or falls back to original blob |
| **Quality selection (240p…4K)** | ❌ | — | Worker emits **only 720p** (`scale=-2:720`). `video_renditions` table unused. **`/master.m3u8`, `/renditions`, `/qualities`→404; `?quality=1080p` ignored.** No ABR/master playlist |
| **Subtitle support (srt/vtt/ass)** | ❌ | — | No subtitle code anywhere. `/subtitles`, `/subtitle.vtt`, `/captions`→404. Player loads bare controller, no ClosedCaptionFile |
| **Playback history (server-side)** | ❌ | — | No history endpoint/table. `/me/playback`, `/me/history`, `/playback/history`→404. Only local resume positions |
| Resume watching | 🟡 | Source (local-only), not Build | `playback_store.dart` saves/reads resume; seekTo on init + 5s persist. **LOCAL-ONLY (per-device, not synced).** This-session, unshipped |
| Player controls (play/pause/seek/fullscreen/share) | 🟡 | Source, not Build | play/pause/scrub/share present. **No explicit fwd/back skip; no fullscreen/orientation toggle.** Unshipped |
| Playback speed (0.5x…2x) | 🟡 | Source, not Build | **BUG vs spec: list = {0.75,1,1.25,1.5,2} — has 0.75x but MISSING required 0.5x.** Unshipped |
| Transcode pipeline (poster + 6s teaser + 720p) | ✅ | Source + **Live** | poster.jpg@1s, teaser.mp4 6s 720p no-audio, stream.mp4 720p h264/aac faststart. On ffmpeg failure marks ready w/o assets so original still streams |
| Share link: unguessable token | ✅ | Source + **Live** | `crypto/rand` 16 bytes→base64url. **Live tokens = 22 url-safe chars = 128 bits;** random token→404, distinct from 410 revoked |
| Share link: password protection | ✅ | Source + **Live** | `has_password:true`; wrong pw→401 `password_required`, right→201. **Correction: bcrypt.DefaultCost, NOT argon2** (confirmed `password.go:8`). Access gate, **not a decryption key** |
| Share link: expiry + revoke + 410 | ✅ | Source + **Live** | `expires_days:7`→exactly +7d; DELETE→204; GET after revoke→**410 `{code:revoked}`** |
| Share link: max_downloads / save cap | 🟡 | Source + **Live** (inert) | Enforcement exists (`shares_handlers.go:237`, count≥cap→410 `limit_reached`) **but create-body struct (`shares_handlers.go:23`) has no `max_downloads` field** (hardcoded nil) — **cap can never trigger via normal use** |
| **"Encrypted link" — content E2E encryption** | ❌ | — | **NOT end-to-end encrypted** — see §3 below |

---

## 3. The Three Explicit Asks

### (a) BATCH (multiple) file upload — ❌ NOT PRESENT

**Verdict: absent in both client and server.** Neither tier supports it.

- **Client:** `lib/features/upload/upload_sheet.dart` calls `FilePicker.platform.pickFiles()` with **no `allowMultiple`** and reads `res?.files.single.path` — single file by construction.
- **Server:** `uploads_handlers.go:172` reads only the first `file` multipart part, then `break`s.
- **Live proof:** A single POST with **two `file` parts created exactly ONE file row** (a.txt kept, b.txt dropped). `POST /v1/uploads/batch`→**404**, `/v1/uploads/multi`→**404**.
- **Do not be misled:** the multi-select bar in the files screen is **bulk delete/move of EXISTING files**, not batch upload.

### (b) FOLDER upload — ❌ NOT PRESENT

**Verdict: absent.** No directory upload of any kind.

- **Client:** there is **no `getDirectoryPath`/directory picker** anywhere in `bytebox-app/lib` (grep for `getDirectoryPath`/`pickDirectory` = 0 hits).
- **What exists instead:** `createFolderFlow` (`lib/features/files/file_ops_ui.dart:15`) + `POST /v1/folders` create a single **empty server-side folder**. They do **not** recursively walk or upload a device folder tree.
- **Live proof:** `POST /v1/uploads/folder`→**404**.

### (c) ENCRYPTED share link — what exists vs what does NOT

**Honest verdict: this is a secure *capability link*, NOT an *encrypted* one.** Calling it "encrypted" would mislead the user.

**What DOES exist (all verified live):**
- **Opaque random token** — 128-bit `crypto/rand` base64url (22 url-safe chars), unguessable. ✅ Live.
- **Password gate** — optional, **bcrypt.DefaultCost** hash (`password.go:8`); wrong pw→401 `password_required`. It is an **access gate, not a decryption key**. ✅ Live.
- **Expiry** — `expires_days` honored exactly (e.g. +7d). ✅ Live.
- **Revoke** — DELETE sets `revoked_at`; subsequent GET→**410**. ✅ Live.
- **Download cap** — `max_downloads` column + enforcement code exist (`shares_handlers.go:237`), **BUT the create-body struct (`shares_handlers.go:23`) has no `max_downloads` field (hardcoded nil)**, so the cap is **inert and can never trigger** through normal API use. 🟡 Live-but-inert.

**What does NOT exist:**
- **True end-to-end / at-rest content encryption.** Grep for `aes`/`cipher`/`encrypt`/`nacl`/`GCM` across `internal/` returns **nothing**; blobstore `Put` is a plain `io.Copy`/`PutObject` (no encryption). Blobs are stored as **plaintext objects** (`blobs/<sha256>`) and `serveObject` streams **raw bytes**. The server, admins, and the object store (R2) can all read the content. The password never participates in decrypting anything.
- **Transport is TLS-in-flight only** — that is the only encryption present (API↔client and API↔R2 for blob fetch). **At-rest in R2 is plaintext** unless R2 server-side encryption (SSE) is enabled at the bucket level, which is out of app scope.

**Accurate language to use:** "secure / private share link" or "password-protected, expiring, revocable link." **Not** "encrypted link."

---

## 4. Unit-Test Results

Two test files were written and run against the **real implementations** (not mocks). **All tests pass: Go 4/4, Flutter 12/12 — 16/16 total, 0 failures.**

### Go — `bytebox-api` (go1.26.3 darwin/arm64; pure-logic, no DB/network)

```
--- PASS: TestDetectKind (25 subtests, all PASS)
--- PASS: TestCopyName (2 subtests)
--- PASS: TestRandomToken
ok  internal/httpapi   1.380s
--- PASS: TestPasswordHashAndCheck
ok  internal/auth      0.943s
```

- **TestDetectKind** (25 cases) — proves the **classifier is correct and case-insensitive**: jpg/png/webp/gif→image, mp4/mkv/mov/avi→video, pdf/docx/xlsx/pptx→doc, zip/rar/7z→archive, **apk/exe/ipa/dmg→app**, mp3/m4a→audio, unknown/no-ext→other, plus `PHOTO.JPG`/`CLIP.MP4`. *(Note: the `→app` mapping is correct in source but the live backend hasn't deployed migration 0005, so live apk uploads still bucket as 'other'.)*
- **TestCopyName** — `clip.mp4`→`clip (copy).mp4`, `noext`→`noext (copy)`.
- **TestRandomToken** — non-empty, URL-safe charset only, two calls differ (confirms the 128-bit share-token generator).
- **TestPasswordHashAndCheck** — bcrypt correct→true, wrong→false, salted (two hashes differ, both verify). Confirms hashing is **bcrypt**, not argon2.

**No production-code findings on the Go side** — every spec assertion held against the real helpers (`detectKind`, `copyName`, `randomToken`, `HashPassword`/`CheckPassword`).

### Flutter — `bytebox-app` (12/12 passed)

```
+12: All tests passed!
```

Two real **production-code findings** surfaced (the tests were written to assert *actual* behavior, not the spec's assumption):

- **FINDING 1 — `FileKind` enum has no `app` value.** `models.dart:71` is `enum FileKind { video, image, doc, audio, archive, other }`. A backend `kind:'app'` payload **falls back to `FileKind.other`** via `firstWhere orElse`. So even after backend 0005 deploys, **apps will display as generic 'other'** until the Flutter enum gains an `app` member. Confirmed by an explicit assertion.
- **FINDING 2 — `formatBytes(1024)` returns `'1.0 KB'`, not `'1 KB'`.** The formatter (`models.dart:333`) uses one decimal for values <100 at non-zero unit index. `formatBytes(0)='0 B'` and `formatBytes(-1)='Unlimited'` match spec exactly; `formatBytes(1610612736)='1.5 GB'`. Cosmetic — fix only if whole-number KB without a decimal is the desired UX.

*Model-parsing coverage:* `User.fromJson` (usedFraction clamped to 0..1 incl. over-quota and unlimited plan), `FileItem.fromJson` (video/image/app-fallback), `ShareSummary.fromJson`, `AppNotification.fromJson` all parse without throwing.

---

## 5. Remediation List

### (a) Deploy / ship what is already coded — *do this first, it's the cheapest truth-gain*

These features exist in source and only need a deploy or a build to become real:

1. **Deploy backend migration 0005 (`app` file kind)** — flips live `.apk/.exe/.ipa` uploads from `other` to `app`. *Pair with Flutter FINDING 1 below or the gain is invisible in-app.*
2. **Deploy the remove-avatar endpoint** — `POST /me/avatar/remove` is 404 live today.
3. **Deploy folder-share view enumeration** — the share-view side can already enumerate folder children in source; it's unreachable until deployed (and until create-side accepts `folder_id`, see below).
4. **Ship an app build carrying this session's UI** — open-file kind-aware viewers, image preview rotate/zoom, multi-select + bulk move/delete, the create-folder button, audio player, and the video player (resume, speed, scrub). All are in source, none are in a shipped build.

### (b) Implement the genuinely-missing items

**Upload (§5) — highest priority, this is the weakest section:**
5. **Multiple / batch upload** — client: add `allowMultiple: true` to the picker + a per-file queue; server: loop all `file` parts (or add a `/uploads/batch` endpoint) instead of `break`-ing after the first.
6. **Folder upload** — add `getDirectoryPath`/directory picker, recursively walk the tree, recreate the folder hierarchy server-side, and upload children (reuse dedup probe).
7. **Chunked / resumable (tus)** — wire the dormant `upload_sessions` schema (`TusID`/`OffsetBytes`) to real offset/resume handlers; add PATCH offset support.
8. **Background upload + queue/pause/resume/retry for the file-upload path** — add `workmanager`/`background_downloader`; generalize the pause/resume/retry that today lives only in the photo-backup controller.

**Auth (§1/§2):**
9. **Forgot-password** — net-new on both tiers: `POST /v1/auth/forgot` + reset-token email flow (backend) and a UI entry point (client).
10. **Google login button** — wire the existing `ApiClient.googleAuth()` (backend already verifies tokens live) to a real button in `auth_screen.dart`.
11. **Enable phone-OTP in the app** — flip `_phoneAuthEnabled` to true (or make it config-driven) and confirm MSG91 SMS delivery (`MSG91_AUTHKEY`).
12. **Splash checks** — add version/force-update (`package_info_plus` + remote min-version), a `/healthz` server-status gate (endpoint already exists live, just un-consulted), and a settings-load step.

**Video (§8):**
13. **HLS multi-quality ladder** — emit 240p/360p/480p/720p/1080p/1440p/4K renditions, populate the unused `video_renditions` table, generate a master playlist, expose variant URLs.
14. **Subtitles (srt/vtt/ass)** — storage + endpoint + `ClosedCaptionFile` in the player.
15. **Server-side playback history** — new watch-history table + endpoint (today resume is local-only, per-device).
16. **Fix playback-speed set** — add the spec-required **0.5x** (current set wrongly substitutes 0.75x); add fwd/back skip + fullscreen/orientation toggle.

**File/Folder manager (§6/§7):**
17. **File sorting** — replace the "Sorting coming soon" stub with a real `?sort=` param (name/size/date) wired through `handleListFiles` and the SQL listings.
18. **Surface last-modified** — render `updated_at` (already returned by `fileJSON`) on the file row so the spec's last-modified date is actually visible (today the row shows only `created_at`).
19. **Copy folder** — add `/v1/folders/{id}/copy` (recursive refcount copy) + client method.
20. **Make folder-share creatable** — add a `folder_id` field to the share-create body struct (`shares_handlers.go:23`); the view side already supports enumeration once deployed.
21. **Folder color / icons / statistics** — add `color` + `icon` columns and file/subfolder-count + size aggregation to `folderJSON`.
22. **Wire the max_downloads cap** — add a `max_downloads` field to the share-create body struct so the existing (currently inert) enforcement at `shares_handlers.go:237` can actually trigger.

**Schema / profile polish (§2/§3):**
23. **Username field** — add a unique `username` column if the spec truly requires it (today only `display_name` exists).
24. **Surface `updated_at`** in `userJSON()`/`/me` (column exists, never returned).
25. **Real login history** — a dedicated `login_history` table capturing IP + device fingerprint + failed attempts (today only `refresh_tokens` UA acts as a de-facto log).
26. **Fix "Sign out of all devices"** — sessions are upserted/keyed so a 2nd login does not add a 2nd row, leaving the `len>1`-gated control rarely able to render; mint one refresh row per login so multi-device revoke works.

**Relevant files:** `bytebox-api/internal/httpapi/{uploads_handlers,shares_handlers,files_handlers,files_ops_handlers,auth_handlers,account_handlers,media_handlers,router}.go`, `bytebox-api/internal/video/video.go`, `bytebox-api/internal/auth/password.go`, `bytebox-api/migrations/{0001_core,0004_storage_features,0005_app_kind}.sql`; `bytebox-app/lib/features/auth/auth_screen.dart`, `bytebox-app/lib/features/files/{files_screen,file_actions,file_ops_ui}.dart`, `bytebox-app/lib/features/upload/upload_sheet.dart`, `bytebox-app/lib/features/player/{video_player_screen,playback_store}.dart`, `bytebox-app/lib/core/{models,api_client,session}.dart`, `bytebox-app/lib/main.dart`. Test files: `bytebox-api/internal/httpapi/zz_verify_test.go`, `bytebox-api/internal/auth/zz_verify_test.go`, `bytebox-app/test/zz_verify_test.dart`.