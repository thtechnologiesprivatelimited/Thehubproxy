# ByteBox Web App: Analysis and Implementation Plan

Status: **proposal, awaiting approval. No code written.**
Date: 2026-08-13
Analysed against: `app/` at `1.5.0+68`, `api/` at git HEAD, live production API, and the
release APK `bytebox-1.5.0-b68-release.apk`.

---

## A. Executive Summary

We are building **ByteBox Web**: a browser-based cloud storage product that gives an
existing ByteBox account everything the Android app does for files, minus the social
layer. Chat, channels, stories and everything that only exists to serve them are out.

The backend does not need to be rebuilt. It already serves 273 routes over one Go API
that the Android app, the marketing site, the admin panel and a Telegram bot all use.
Roughly 60 of those routes are the storage product, and almost all of them are usable
from a browser today. What the web needs is a small, additive set of changes, listed
precisely in section I: CORS on the R2 bucket, one origin added to an env var, a
storage aggregate endpoint, pagination, and an activity feed. Nothing that breaks the
app.

Three things genuinely do not exist yet and must not be faked: a per-user storage
breakdown by file type, a user-visible activity history, and resumable uploads. Each
is called out as a **Recommended Backend Enhancement** with the exact work required.

### A note on method

The brief asks for APK analysis. I had something strictly better: the source the APK
was built from. `app/pubspec.yaml` reads `1.5.0+68` and `aapt2 dump badging` on the
release APK reads `versionCode='68' versionName='1.5.0'`, so the source tree and the
shipped binary are the same build. Reading Dart source and Go handlers gives exact
request shapes, error codes and auth logic that decompilation only approximates. I
used the APK binary directly for the things only it can answer: package identity and
the permission manifest (section B.9).

Everything below was verified by reading code or by probing the live API. Where I
could not verify something, it is marked **UNVERIFIED** and appears again in the
Questions section.

---

## B. APK Analysis

### B.1 Identity and shape

| Property | Value | Source |
|---|---|---|
| Package | `com.byteboxapp.com` | APK manifest |
| Version | `1.5.0` build `68` | APK manifest |
| minSdk / targetSdk | 24 / 36 | APK manifest |
| Distribution | Google Play (direct APK retired) | `web/.env.production` |
| Size | 92.9 MB | filesystem |
| API base | `https://api.byteboxapp.com` | `app/lib/core/env.dart` |
| Flutter, Riverpod, Dio | 156 Dart files, 50,886 LOC | source |

### B.2 Navigation structure

Five bottom tabs (`app/lib/app/app_shell.dart`):

1. **Home** dashboard
2. **Files** browser
3. **Market** or **Byte AI** (the centre tab swaps based on the `market_enabled`
   flag from `GET /v1/config`)
4. **Chats** (excluded from web)
5. **Me** account

Above the tabs sits a gate chain in `main.dart` `RootGate`, evaluated in this order:

```
bootstrapping → force-update check → onboarding → consent → sign-in
  → email verification (if an email is set and unverified)
  → choose-username (if the handle is still auto-assigned, skippable)
  → HomeShell
```

### B.3 Screen inventory (storage side)

| Screen | File | What it does |
|---|---|---|
| Onboarding | `features/onboarding/onboarding_screen.dart` | First-run carousel |
| Consent | `features/consent/consent_screen.dart` | Privacy consent, stored locally |
| Auth | `features/auth/auth_screen.dart` | Phone OTP, email+password, referral code |
| Email verify | `features/auth/email_verify_screen.dart` | 6-digit code, resend |
| Choose username | `features/auth/choose_username_screen.dart` | Live availability check |
| Update required | `features/update/update_required_screen.dart` | Version gate |
| Home | `features/home/home_screen.dart`, `home_widgets.dart` | Storage card, recent, starred, upload, backup, invite, premium |
| Files | `features/files/files_screen.dart` | Browser, filter chips, sort, grid/list, multi-select |
| Folder | `features/files/folder_screen.dart` | Folder contents |
| Scoped files | `features/files/scoped_files_screen.dart` | Filtered subsets (recent, starred, by kind) |
| File actions | `features/files/file_actions.dart` | Rename, move, copy, delete, star, share link, save to device, send to chat |
| Search | `features/search/search_screen.dart` | Server search with kind/date/size facets |
| Trash | `features/trash/trash_screen.dart` | Restore, delete forever, empty |
| Shared links | `features/shared/shared_screen.dart` | Owned links, counts, copy, revoke |
| Share landing | `features/share/share_screen.dart` | Public link view, save to my ByteBox |
| Upload sheet | `features/upload/upload_sheet.dart` | Photos, videos, documents, ZIP, application |
| Upload manager | `features/upload/upload_manager_screen.dart` | Queue, progress, retry |
| Upload prefs | `features/account/upload_preferences_screen.dart` | Wi-Fi only and similar |
| Backup | `features/backup/backup_screen.dart` and `select/` | Camera-roll scan, granular select, incremental |
| Restore | `features/backup/restore/restore_screen.dart` | Vault to Files |
| Manage storage | `features/backup/manage_storage_screen.dart` | Free up space |
| Video player | `features/player/video_player_screen.dart` | Gestures, aspect, captions, resume, speed |
| Audio player | `features/audio/audio_player_screen.dart` | Reuses video_player |
| Archive viewer | `features/files/archive_viewer_screen.dart` | ZIP browse, password, extract |
| Byte AI | `features/byteai/` | On-device assistant over the user's files |
| Notifications | `features/notifications/notifications_screen.dart` | Inbox, mark read, delete |
| Account | `features/account/account_screen.dart` | Name, QR, notifications, shared links, upload manager, privacy, password, devices, legal |
| Sessions | `features/account/sessions_screen.dart` | Active sessions, revoke |
| Privacy | `features/account/privacy_screen.dart`, `last_seen_privacy_screen.dart` | Visibility settings |
| Appearance | `features/account/appearance_screen.dart` | Theme |
| Pricing | `features/billing/pricing_screen.dart` | Plans, Play Billing via RevenueCat |
| Referral | `features/referral/referral_screen.dart` | Invite code and stats |
| Downloads | `features/download/download_manager.dart`, `media_store.dart`, `save_to_device.dart` | Save to device storage |
| Market | `features/market/*` (15 files) | Store, wallet, coins, earn, withdraw |
| Chat and channels | `features/chat/*` (48 files) | Excluded |
| Stories | `features/stories/*` | Excluded |

### B.4 File management, verified behaviours

- **Browse** is per-folder. `GET /v1/files` returns `{folder_id, folders[], files[]}`
  for the root, `?folder=<uuid>` for a subfolder.
- **Sort** (name, size, date modified, asc/desc) is **client-side only**. There is no
  server sort parameter.
- **Filter chips** (All, Images, Videos, Docs, Audio, Apps, Other) filter the already
  loaded list client-side.
- **Grid and list view** toggle exists.
- **Multi-select with bulk move and delete** exists, implemented as a client loop over
  the single-item endpoints. There is no bulk API.
- **Rename and move** are one endpoint, `PATCH /v1/files/{id}` with `{name?,
  folder_id?, to_root?}`. It enforces case-insensitive name uniqueness inside a folder
  and returns `409 file_exists` on collision.
- **Copy** is `POST /v1/files/{id}/copy`, a refcount bump with zero bytes written.
- **Delete** is soft by default (recycle bin). `?permanent=1` purges and refunds quota.
- **Star** is `PATCH /v1/files/{id}/star`.
- **Folders** support create, rename, move, soft delete, restore. Subtree walks are
  done in Go, not SQL, because sqlc cannot parse recursive CTEs.
- **Recycle bin** lists top-level trashed items only, so a trashed folder appears once
  rather than as a folder plus every file inside it. A janitor purges after 30 days.

### B.5 Upload, verified behaviours

Two paths, both in `app/lib/core/api_client.dart`:

1. **Direct multipart** (`POST /v1/uploads/direct`): the file streams through the API
   box, which hashes it, dedups, and commits. Server cap `256 MB`
   (`maxUploadBytes`), and Cloudflare caps proxied bodies at 100 MB in front of it.
2. **Presigned direct-to-R2** (`uploadResumable`), the path the app actually prefers:
   - client computes SHA-256 of the whole file
   - `POST /v1/uploads/presign` with `{sha256, size_bytes, name, folder_id, backup}`
   - if the blob already exists the server instant-links it and **no bytes move**
   - otherwise it quota-gates and returns `{put_url, key}`, valid 2 hours
   - client `PUT`s the bytes straight to R2 with a clean client, no bearer header
   - `POST /v1/uploads/commit` re-reads the object from R2, verifies the hash
     server-side, then creates the blob and file rows

Despite the method name `uploadResumable`, **this is a single PUT with no resume and
no multipart**. An interrupted upload restarts from zero. Additional facts:

- `POST /v1/uploads/probe` is hash-first instant upload for a single file.
- `POST /v1/uploads/check-batch` takes up to 5000 hashes and returns the subset the
  user already has, which is what makes incremental backup cheap.
- Name collisions inside a folder auto-suffix as `name (1)`, `name (2)`.
- Quota is enforced server-side on every path. Over quota returns
  `413 quota_exceeded` and writes a notification.
- Per-plan max file size lives in `plans.max_file_bytes`: free 4 GiB, premium 20 GiB.
  **UNVERIFIED**: I did not find server-side enforcement of `max_file_bytes` on the
  upload path. It is returned in `GET /v1/plans` and appears advisory.

### B.6 Download and streaming, verified behaviours

- `GET /v1/files/{id}/content` streams bytes with HTTP range support. Media kinds get
  `Content-Disposition: inline`, everything else `attachment`.
- `GET /v1/files/{id}/stream` serves the transcoded 720p playback copy when the worker
  has produced one, falling back to the original.
- `GET /v1/files/{id}/poster` serves the video thumbnail.
- **`?resolve=1`** on any of those returns `{"url": "<presigned R2 URL>", "direct":
  true}` instead of bytes. This is deliberately a JSON body, not a 302, because S3 and
  R2 reject a presigned request that also carries an `Authorization` header. This
  matters enormously for the web (section J).
- Every open of `/content` or `/stream` emits a server-side `file.downloaded` event
  with `{file_id, kind, bytes, name, via}`. Range requests that are not `bytes=0-` are
  skipped so a seek does not double count.
- Subtitles: `PUT/GET/DELETE /v1/files/{id}/subtitle` for user-uploaded `.srt`/`.vtt`.

### B.7 Sharing, verified behaviours

`POST /v1/shares` accepts `{file_id | folder_id, permission: view|download, password?,
expires_days?, max_downloads?}` and returns `{token, url}` where the url is
`https://byteboxapp.com/s/<token>`.

- `GET /v1/shares` lists the owner's links with real `view_count`, `save_count`,
  `download_count`, `max_downloads`, expiry and file metadata.
- `DELETE /v1/shares/{token}` revokes. A revoked link answers `410`.
- `GET /v1/shares/{token}` is public and returns metadata plus `preview_url`,
  `poster_url` and, for unprotected video and audio, `stream_url`. It increments
  `view_count` and notifies the owner on the first open only.
- `POST /v1/shares/{token}/save` is the growth loop: refcount bump into the saver's
  account, quota charged, password and max-download caps enforced.

### B.8 Auth, verified behaviours

Four sign-in rails exist in the API. Their live production status, probed today:

| Rail | Endpoint | Live status |
|---|---|---|
| Phone OTP via MSG91 hosted widget | `POST /v1/auth/msg91/verify` | **Enabled.** Empty token returns `400 invalid_input`, not `503 otp_unavailable`, which is the tell that the verifier is configured. This is the app's primary rail. |
| Email + password | `POST /v1/auth/register`, `/login` | **Enabled.** |
| Server-side OTP | `POST /v1/auth/otp/request`, `/otp/verify` | **Routed but not deliverable.** `MSG91_OTP_TEMPLATE_ID` is absent from the production env, so `OTPService.send` would call MSG91 with an empty template. |
| Google | `POST /v1/auth/google` | **Not configured.** `GOOGLE_CLIENT_ID` is absent from the production env, so `VerifyGoogle` fails before it ever calls Google. |
| Apple | `POST /v1/auth/apple` | **Stub**, returns `501`. |

Session mechanics, identical on every rail (`issueSession`):

- Response is `{access_token, refresh_token, expires_in, user}`.
- Access token is a JWT. Refresh token is a random 32-byte opaque string, stored
  hashed (SHA-256) in `refresh_tokens` with the user agent and an expiry.
- `POST /v1/auth/refresh` **rotates**: the presented token is revoked and a brand new
  pair is issued. A refresh therefore invalidates the old refresh token immediately.
- `POST /v1/auth/logout` revokes one refresh token and returns `204`.
- A non-`active` account (suspended, deleted) can never mint a session on any rail.
- `GET /v1/me/sessions`, `DELETE /v1/me/sessions/{id}`, `POST
  /v1/me/sessions/revoke_all` manage devices.

Rate limits by IP, from `router.go`: register 20/hour, login 30/hour, otp/request
**10/hour**, otp/verify 30/hour, msg91/verify 30/hour, email resend 5/hour.

New versus existing user: both phone rails create the account transparently on first
sight, with `display_name` deliberately left empty so the phone number is never
published as a name. A trigger from migration 0051 mints a `user_xxxxxxxx` handle.
Email registration creates the account, emails a 6-digit code, and the client gates on
`email_verified`.

**Important**: email verification is enforced by the **client**, in `RootGate`. I found
no server-side middleware that blocks an unverified account. The web must apply the
same gate for parity, and should not treat it as a security control on either client.

### B.9 Permissions (from the APK manifest)

`INTERNET`, `READ_MEDIA_IMAGES/VIDEO/AUDIO`, `READ_EXTERNAL_STORAGE` (≤32),
`WRITE_EXTERNAL_STORAGE` (≤28), `CAMERA`, `ACCESS_FINE/COARSE_LOCATION`,
`RECORD_AUDIO`, `READ/WRITE_CONTACTS`, `POST_NOTIFICATIONS`,
`REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`, `FOREGROUND_SERVICE`,
`FOREGROUND_SERVICE_DATA_SYNC`, `ACCESS_NETWORK_STATE`, `WAKE_LOCK`,
`com.android.vending.BILLING`, `USE_BIOMETRIC`, `USE_FINGERPRINT`, AdMob ad-ID and
AdServices permissions, FCM receive, install-referrer.

Web equivalents: only the File System Access and file-picker APIs matter. Location,
contacts, microphone, camera and biometrics are all chat, stories or mobile-only and
are out of scope. Notifications could map to Web Push in a later phase.

### B.10 Error, empty, loading and offline behaviour observed

- Errors are a consistent envelope: `{"error":{"code":"...","message":"..."}}` with
  human-readable messages the app surfaces directly.
- Empty states exist per surface: "No files yet", "Nothing here yet", "No starred
  files", "Recycle bin is empty", "No files match your filters", "Start typing to
  search", "This archive is empty".
- Loading is per-provider via Riverpod `FutureProvider`, so each card loads
  independently.
- Offline: `connectivity_plus` is a dependency and upload preferences include a
  network condition gate. There is no offline file cache. Cached thumbnails come from
  `cached_network_image`.
- Dio interceptor auto-refreshes on `401` and retries once, with a single-flight guard
  so concurrent 401s do not stampede the refresh endpoint. Auth calls themselves are
  excluded from that retry.

---

## C. Complete Feature Inventory

Grouped, with the API each one uses. Chat, channel, story and market entries are
listed for completeness and then excluded.

**Auth and account**: phone OTP sign-in, email+password sign-in, registration with
referral code, email verification, username selection and availability check, profile
edit (name, bio, avatar), avatar upload and removal, password change, session list and
revoke, privacy settings, notification preferences, account deletion, logout.

**Storage core**: browse root and folders, create/rename/move/delete/restore folder,
upload single and multiple, folder upload, upload queue with progress and retry,
instant dedup upload, batch presence check, download, save to device, stream video,
poster thumbnails, subtitles, rename, move, copy, star, soft delete, restore,
permanent delete, empty trash, search with kind/date/size facets, duplicate detection,
recent files, starred files, backup vault list, remove from vault, sort, filter,
grid/list, multi-select and bulk actions, storage used and quota display.

**Sharing**: create link with permission, password, expiry and download cap; list own
links with view/save/download counts; copy link; revoke link; public share landing
with teaser preview; save shared file to my ByteBox.

**Viewing**: image viewer with rotate and reset, video player with gestures, aspect
modes, captions, resume and speed, audio player, ZIP archive browser with password and
extract, PDF and document open via external handler.

**Engagement**: notification inbox with unread badge, mark read, delete, clear;
referral code and stats; Byte AI on-device assistant; pricing and plan display;
in-app purchase via Play Billing and RevenueCat; AdMob ads.

**Excluded groups**: chat (1:1, groups, attachments, reactions, replies, forwards,
pins, typing, presence, receipts, wallpapers, stickers, saved messages, contacts,
blocks, reports), channels (create, manage, posts, comments, polls, scheduling,
moderation, invites, bans, stats, admin log), stories, market and wallet (stores,
items, purchases, coins, watch and earn, withdrawals), device push registration,
version gate.

---

## D. APK to Web Feature Matrix

Priority key: **M** must have, **S** should have, **N** nice to have, **X** exclude.

| APK Feature | In APK | Web version | Include | Reason | Web location | Backend needed |
|---|---|---|---|---|---|---|
| Phone OTP sign-in (MSG91 widget) | Yes | Yes | **M** | Primary rail; MSG91 ships a web widget against the same widget id | `/login` | `POST /v1/auth/msg91/verify` as-is |
| Email + password sign-in | Yes | Yes | **M** | Live and browser-native | `/login` | `/v1/auth/login` as-is |
| Registration + referral code | Yes | Yes | **M** | Same contract | `/login` | `/v1/auth/register` as-is |
| Email verification code | Yes | Yes | **M** | Client gate parity | `/verify-email` | `/v1/me/email/verify`, `/resend` |
| Google sign-in | Present, unconfigured | Yes | **S** | Best web conversion; needs a web OAuth client | `/login` | Accept a second audience |
| Apple sign-in | 501 stub | No | **X** | Not implemented anywhere | n/a | n/a |
| Server-side OTP | Routed, undeliverable | Fallback only | **N** | Template id missing in prod | `/login` | Set `MSG91_OTP_TEMPLATE_ID` |
| Choose username | Yes | Yes | **S** | Same gate as app | `/onboarding/username` | `PATCH /v1/me`, `check-username` |
| Session refresh and rotation | Yes | Yes | **M** | Required for any session | transparent | `/v1/auth/refresh` as-is |
| Logout | Yes | Yes | **M** | Core | header menu | `/v1/auth/logout` |
| Manage devices and sessions | Yes | Yes | **S** | Real security value on web | `/settings/security` | existing |
| Change password | Yes | Yes | **S** | Core account hygiene | `/settings/security` | `/v1/me/password` |
| Profile edit and avatar | Yes | Yes | **S** | Core | `/settings/profile` | `PATCH /v1/me`, avatar routes |
| Delete account | Yes | Yes | **N** | Compliance parity, low traffic | `/settings/security` | `DELETE /v1/me` |
| Privacy settings | Yes | Partial | **N** | Most toggles govern chat visibility | `/settings/privacy` | `/v1/me/privacy` |
| Browse root and folders | Yes | Yes | **M** | The product | `/files` | `GET /v1/files` |
| Create folder | Yes | Yes | **M** | Core | `/files` | `POST /v1/folders` |
| Rename folder | Yes | Yes | **M** | Core | `/files` | `PATCH /v1/folders/{id}` |
| Move folder | Yes | Yes | **S** | Core, drag-and-drop on web | `/files` | `PATCH /v1/folders/{id}` |
| Delete and restore folder | Yes | Yes | **M** | Core | `/files`, `/trash` | existing |
| Upload files | Yes | Yes | **M** | The product | global drop zone | presign + commit |
| Multiple upload | Yes | Yes | **M** | Desktop expectation | upload panel | existing |
| Drag and drop upload | No (mobile) | Yes | **M** NEW | Desktop expectation | any page | none |
| Folder upload | Yes | Yes | **S** | `webkitdirectory` gives it free | upload panel | none |
| Upload progress and queue | Yes | Yes | **M** | Long transfers need it | upload panel | none |
| Cancel upload | Yes | Yes | **M** | Core | upload panel | none |
| Retry failed upload | Yes | Yes | **M** | Core | upload panel | none |
| Resume interrupted upload | **No** | No in v1 | **N** | Single PUT, no multipart | upload panel | multipart presign, Phase 2 |
| Instant dedup upload | Yes | Yes | **M** | Free win, same hash contract | upload panel | `/uploads/presign` |
| Duplicate skip (batch check) | Yes | No | **X** | Serves camera-roll backup only | n/a | n/a |
| Download single file | Yes | Yes | **M** | The product | file row, preview | `?resolve=1` |
| Download multiple as ZIP | **No** | Phase 2 | **N** NEW | Nothing server-side today | selection bar | new zip endpoint |
| Save to device storage | Yes | n/a | **X** | Browser download is the equivalent | n/a | n/a |
| Stream video | Yes | Yes | **M** | Core viewing | preview | `/stream?resolve=1` |
| Video poster thumbnails | Yes | Yes | **M** | Grid quality | `/files` | `/poster?resolve=1` |
| Subtitles upload and display | Yes | Yes | **N** | Exists, low traffic | preview | existing |
| Image viewer | Yes | Yes | **M** | Core | preview | `?resolve=1` |
| Audio player | Yes | Yes | **S** | Cheap, native `<audio>` | preview | `?resolve=1` |
| PDF preview | External handler | Yes | **S** NEW | Browsers render PDFs natively | preview | none |
| Text and code preview | No | Yes | **N** NEW | Trivial for small files | preview | none |
| Office documents | External handler | No | **X** | Needs a viewer service | download instead | n/a |
| ZIP archive browse | Yes | No in v1 | **N** | Client-side unzip is heavy | download instead | n/a |
| Rename file | Yes | Yes | **M** | Core | context menu | `PATCH /v1/files/{id}` |
| Move file | Yes | Yes | **M** | Core, drag-and-drop | context menu | same |
| Copy file | Yes | Yes | **S** | Zero-cost server side | context menu | `/copy` |
| Star and unstar | Yes | Yes | **S** | Existing concept | file row | `/star` |
| Delete to recycle bin | Yes | Yes | **M** | Core | context menu | `DELETE /v1/files/{id}` |
| Restore from bin | Yes | Yes | **M** | Core | `/trash` | `/restore` |
| Delete forever | Yes | Yes | **M** | Core | `/trash` | `?permanent=1` |
| Empty recycle bin | Yes | Yes | **S** | Core | `/trash` | `/files/trash/empty` |
| Multi-select | Yes | Yes | **M** | Desktop expectation, shift-click | `/files` | none |
| Bulk delete and move | Yes | Yes | **M** | Client loop, same as app | selection bar | none |
| Sort | Client-side | Yes | **M** | Must be server-side at scale | `/files` | sort params, see I |
| Filter by type | Client-side | Yes | **M** | Same | `/files` | `kind` facet exists |
| Grid and list view | Yes | Yes | **M** | Desktop expectation | `/files` | none |
| Search with facets | Yes | Yes | **M** | Real server search | `/search` | `/v1/files/search` |
| Duplicate finder | Yes | Yes | **S** | Real endpoint, real value | `/storage` | `/v1/files/duplicates` |
| Recent files | Yes | Yes | **M** | Core | `/recent` | `/v1/files/recent` |
| Starred files | Yes | Yes | **S** | Core | `/starred` | `/v1/files/starred` |
| Backup vault list | Yes | Read-only | **N** | Vault is a mobile concept, list is generic | `/files?vault` | `/v1/files/media` |
| Remove from vault | Yes | Yes | **N** | Pairs with the list | file row | `/backup` |
| Camera-roll backup engine | Yes | No | **X** | No camera roll in a browser | n/a | n/a |
| Storage used and quota | Yes | Yes | **M** | Authoritative from `/v1/me` | everywhere | existing |
| Storage by file type | **No** | Yes | **S** NEW | Must be server-computed to be honest | `/storage` | new aggregate |
| File count | **No** | Yes | **S** NEW | Same aggregate | `/storage` | new aggregate |
| Largest files | **No** | Yes | **N** NEW | Same aggregate or sorted query | `/storage` | sort by size |
| Create share link | Yes | Yes | **M** | Core, all options | context menu | `POST /v1/shares` |
| Share options (password, expiry, cap) | Yes | Yes | **M** | Already supported | share dialog | same |
| List own share links | Yes | Yes | **M** | Real counts | `/shared` | `GET /v1/shares` |
| Revoke share link | Yes | Yes | **M** | Core | `/shared` | `DELETE /v1/shares/{token}` |
| Public share landing | Yes (web already) | Keep | **M** | Already live on the marketing site | `byteboxapp.com/s/:token` | existing |
| Save shared file to my ByteBox | Yes | Yes | **S** | Growth loop, needs a session | share page | `/save` |
| Share to chat | Yes | No | **X** | Chat | n/a | n/a |
| Notification inbox | Yes | Filtered | **S** | Keep storage, share and system rails | `/notifications` | existing |
| Push notifications | FCM | No in v1 | **N** | Web Push is separate work | n/a | Phase 2 |
| Referral code and stats | Yes | Yes | **S** | Growth, not chat | `/settings/referral` | `/v1/referrals` |
| Pricing and plans | Yes | Read-only | **S** | Display is honest, purchase is not | `/settings/plan` | `/v1/plans` |
| Buy premium | Play Billing | **No** | **X** | Razorpay web rail is a 501 stub | n/a | Phase 2 project |
| Byte AI assistant | Yes | No in v1 | **N** | On-device logic, would need a port | n/a | none |
| AdMob ads | Yes | No | **X** | Mobile SDK | n/a | n/a |
| Version force-update gate | Yes | No | **X** | Web always serves latest | n/a | n/a |
| Activity history | **No** | Yes | **S** NEW | Events exist, no user endpoint | `/activity` | new endpoint + events |
| View and download counts per file | **No** | Phase 2 | **N** NEW | Only share-level counts exist | details panel | new counters |
| Chat, channels, stories, market | Yes | No | **X** | Out of scope by instruction | n/a | n/a |

---

## E. Included Features (web scope)

Everything marked M or S above. Concretely, the web app ships:

sign-in by phone OTP and by email and password, registration with referral code, email
verification, username selection, session refresh, logout, session and device
management, password change, profile and avatar editing, file browsing with folders,
folder create rename move delete and restore, upload by drag and drop and by picker
including whole folders, an upload queue with per-file and overall progress, cancel and
retry, instant dedup, download, video and audio streaming, image PDF text and video
preview, rename, move, copy, star, delete to bin, restore, delete forever, empty bin,
multi-select with bulk delete and move, server-backed search with type date and size
filters, duplicate detection, recent and starred views, a storage page with
authoritative usage and a server-computed type breakdown, share link creation with
password expiry and download caps, a shared-links manager with real counts and revoke,
a filtered notification inbox, referral stats, and a read-only plan page.

---

## F. Excluded Features

**Chat and channel family, excluded entirely.** Chats list, 1:1 and group threads,
message send edit delete forward reply pin, reactions, typing indicators, presence and
last seen, delivery and read receipts, chat wallpapers, stickers, saved messages,
group creation and administration, invite links, channels of every kind including
creation, posts, comments, polls, scheduling, moderation, bans, statistics and admin
logs, stories, contacts and contact requests, block list, user reports, user search and
suggestions, QR connect, the WebSocket realtime hub, and every notification rail that
exists to serve them.

**Excluded for other reasons.** Camera-roll backup engine and its selection and
preview screens, save-to-device via MediaStore, AdMob, Play Billing purchase flow,
marketplace and ByteCoin wallet and watch-to-earn and withdrawals, device FCM token
registration, the mobile force-update gate, Byte AI in v1, ZIP archive browsing in v1,
Office document rendering.

**Explicitly kept even though chat also uses it**: uploading, downloading, previewing
and link-sharing of files. Only the chat-specific verbs ("Send to Chat", "Share to a
channel") are removed.

---

## G. New Web Enhancements

All clearly **NEW**. None of these exist in the APK.

1. **NEW** Drag and drop upload anywhere on the page, including whole folders.
2. **NEW** Desktop keyboard model: shift-click and ctrl-click range selection,
   `Delete` to bin, `F2` rename, `Ctrl/Cmd+A` select all, `/` to focus search,
   `Escape` to clear.
3. **NEW** Right-click context menu on rows and on empty space.
4. **NEW** Resizable, sortable file table with columns for name, size, type, modified.
5. **NEW** In-browser PDF preview, and text and code preview for small files.
6. **NEW** A details side panel with everything the API actually returns.
7. **NEW** Storage page with a server-computed breakdown by type, file count and
   largest files. Depends on the new aggregate endpoint. Until that ships, the page
   shows only used, quota and remaining, which are authoritative today.
8. **NEW** Activity feed. Depends on the new activity endpoint plus new server events.
   Until both ship, the page is not built at all rather than filled with guesses.
9. **NEW** Upload panel that survives navigation within the app, with speed and time
   remaining derived from real progress events.
10. **NEW** Multi-file ZIP download. Phase 2, requires a backend job.

---

## H. Authentication Flow

### H.1 The exact existing flow

**Phone, the primary rail.**

```
enter phone → MSG91 widget sends the SMS and verifies the code entirely inside MSG91
  → widget returns an access token to the client
  → POST /v1/auth/msg91/verify {access_token}
  → server calls MSG91 verifyAccessToken with the server-side authkey
  → server reads the verified phone from MSG91's response, never from a client field
  → GetUserByPhone, or CreateUser with phone_verified = true and an empty display name
  → issueSession → {access_token, refresh_token, expires_in, user}
```

The code never touches our API. We only ever see MSG91's signed access token. This is
the single most important property to preserve on web, and it is exactly why the same
endpoint can serve a browser unchanged.

**Email.**

```
register {email, password ≥ 8, display_name?, referral_code?}
  → 409 email_taken if the address exists
  → creates user, emails a 6-digit code, applies referral (+5 GiB both sides)
  → issueSession, HTTP 201
login {email, password} → 401 bad_credentials on any failure → issueSession, HTTP 200
```

**Session lifecycle.** Access JWT plus opaque refresh token. `POST /v1/auth/refresh`
revokes the presented token and issues a fresh pair. Any `401` on a non-auth call
triggers one refresh and one retry, single-flighted.

**Failure modes, verified.** Wrong OTP returns `401 bad_otp` on the server rail; on the
widget rail MSG91 owns the retry and our endpoint returns `401 invalid_token` for a bad
or expired access token. Expired or revoked refresh returns `401 invalid_refresh`.
Suspended account returns `403 account_suspended`. OTP request is capped at 10 per hour
per IP plus a 30 second per-phone cooldown, and codes live 5 minutes.

**Is email mandatory?** No. A phone account has no email. Verification is only enforced
when an email is present, and only by the client.

### H.2 Web implementation

Same endpoints, same rails, same contract. Two decisions:

**Decision 1: how the web performs phone OTP.** Use MSG91's browser widget with the
same `widgetId` and `tokenAuth` the app embeds, then post the resulting access token to
the unchanged `/v1/auth/msg91/verify`. **UNVERIFIED**: whether this specific MSG91
widget has the web channel enabled. This must be confirmed in the MSG91 console before
Phase 1 starts. If it is not enabled, the fallback is email and password for web v1
while the widget is enabled, because the server-side OTP rail is missing its template
id and would need its own configuration and testing.

**Decision 2: where the browser keeps tokens.** Recommended: **access token in memory
only, refresh token in an HttpOnly cookie**, which needs three small additive endpoints
that wrap the existing `issueSession` (section R). The access token never touches
`localStorage`, so an XSS cannot exfiltrate a long-lived credential, and the refresh
cookie is unreadable to script. The alternative, storing the refresh token in
`localStorage` and shipping zero backend changes, is faster but means any successful
XSS is a full account takeover with no expiry. Given that this product holds people's
private files, take the cookie route.

Cookie attributes: `HttpOnly; Secure; SameSite=Lax; Path=/v1/auth/web; Domain` left
host-only. `SameSite=Lax` is sufficient because the only cookie-authenticated routes
are the three web-auth endpoints and they are all POST, and we add a CSRF token on top
(section N).

---

## I. Backend and API Analysis

### I.1 Can we reuse the current backend?

**Yes, almost entirely.** Verdict: **reuse, with five additive changes for v1 and four
more for Phase 2.** No breaking change to any existing endpoint. No new service.

The API was built client-agnostic: JWT bearer auth, JSON envelopes, a CORS middleware
that already exists, and object storage behind presigned URLs. Nothing about it is
Android-specific.

### I.2 Required for v1, in dependency order

1. **R2 bucket CORS policy.** The browser cannot `PUT` to a presigned R2 URL, nor
   `GET` a presigned URL from `fetch`, without a bucket CORS rule. The Android app is
   not subject to CORS, so this has certainly never been configured. Needs
   `AllowedOrigins: [https://app.byteboxapp.com]`, `AllowedMethods: [GET, PUT, HEAD]`,
   `AllowedHeaders: [content-type]`, `ExposeHeaders: [etag]`. **This is the single
   hardest blocker and should be proven on day one**, because if it cannot be
   configured the entire web upload story changes.
2. **`ALLOWED_ORIGINS`.** Production currently reads
   `https://byteboxapp.com,https://admin.byteboxapp.com`. Add the web app origin. One
   env value, one container restart, no code change. If the app is served from a path
   on `byteboxapp.com` instead of a subdomain, nothing changes at all.
3. **Pagination and sorting on file listings.** `ListRootFiles` and `ListFilesInFolder`
   have **no LIMIT at all**, and `SearchFiles` is a hard `LIMIT 200` with no offset and
   no sort parameter. A user with 5,000 files in one folder gets 5,000 rows in one
   JSON response, and search silently truncates. Add `?limit`, `?cursor`, `?sort`,
   `?order` with backwards-compatible defaults so the app is untouched.
4. **`GET /v1/me/storage`.** One `GROUP BY kind` over `files` for the caller, returning
   per-kind bytes and counts plus the total. An identical global query already exists
   in `analytics.sql` for the admin panel, so this is a scoped copy. Without it, any
   type breakdown on web would be computed from at most 200 search rows, which is a
   lie at scale.
5. **Web auth cookie endpoints.** Three thin wrappers, section R.

### I.3 Required for Phase 2

6. **`GET /v1/activity`** reading the `events` table for the caller.
7. **New server-side events**: `file.uploaded`, `file.deleted`, `file.restored`,
   `file.renamed`, `file.moved`, `file.copied`, `share.created`, `share.saved`. Today
   only `file.downloaded` is emitted server-side, so an activity feed built now would
   be a download log wearing a costume.
8. **Multipart presigned upload** for genuinely resumable large-file uploads.
9. **`POST /v1/downloads/zip`** as an asynq job producing a temporary R2 object.

### I.4 Also worth fixing while we are here

- **Google sign-in accepts exactly one audience.** `VerifyGoogle` compares
  `payload.Aud != v.googleClientID`. A web OAuth client id differs from the Android
  one, so web Google sign-in requires accepting a list. Change `GOOGLE_CLIENT_ID` to a
  comma-separated `GOOGLE_CLIENT_IDS` and check membership. Also note the env var is
  absent in production today, so the rail is off for every client.
- **Verification email sends from `hello@unfyltered.com`.** `SMTP_FROM` on the
  production box belongs to a different brand. On mobile this is merely odd. On web,
  where email sign-up will be far more common, it will hurt deliverability and trust.
  Move to `noreply@byteboxapp.com`.
- **`max_file_bytes` appears unenforced** on the upload path. Worth confirming before
  the web starts accepting multi-gigabyte drops.

### I.5 Endpoint reuse table

| Group | Endpoints | Web status |
|---|---|---|
| Auth | register, login, msg91/verify, otp/request, otp/verify, google, refresh, logout | **as-is** |
| Account | me GET PATCH DELETE, me/password, me/email/verify, me/email/resend, me/avatar, me/avatar/remove, me/privacy, me/notification-prefs, me/sessions and revoke, users/check-username | **as-is** |
| Files | files, files/recent, files/starred, files/media, files/trash, files/trash/empty, files/search, files/duplicates, files/{id}, content, stream, poster, subtitle, star, PATCH, copy, restore, backup, DELETE | **as-is**, plus pagination and sort |
| Folders | folders GET POST, folders/{id} PATCH restore DELETE | **as-is** |
| Uploads | probe, presign, commit, direct | **as-is**, needs R2 CORS |
| Shares | shares GET POST, shares/{token} DELETE, save, public view teaser poster stream | **as-is** |
| Notifications | list, unread, read_all, clear, read, delete | **as-is**, filtered client-side |
| Meta | plans, config | **as-is** |
| Referrals | referrals | **as-is** |
| Analytics | events | **as-is** |
| Chat, channels, stories, stickers, market, wallet, earn, ws, presence, contacts, blocks, reports, devices, version | | **not called by web** |

---

## J. Storage System

### J.1 What is authoritative today

`GET /v1/me` returns `quota_bytes`, `used_bytes`, `plan` and `backup_bytes`. These are
server-maintained: `used_bytes` is incremented on every commit and decremented on
purge, and there is an invariant test proving it returns to its starting value across
upload, copy, trash, restore and purge. **Remaining is `quota_bytes - used_bytes`**,
and `quota_bytes < 0` means unlimited. The web must render these and never recompute
them.

`GET /v1/plans` gives `quota_bytes`, `max_file_bytes`, `price_inr` and a features blob.

`GET /v1/files/duplicates` gives real duplicate groups and `reclaimable_bytes`.

`GET /v1/shares` gives real per-link `view_count`, `save_count` and `download_count`.

### J.2 What does not exist and will not be faked

- **Storage by file type.** No per-user aggregate. Ships with the new
  `GET /v1/me/storage` and not before.
- **File count.** Same endpoint.
- **Per-file view and download counts, last viewed, last downloaded.** The `events`
  table records `file.downloaded` with a `file_id`, so this is derivable, but there is
  no endpoint and no index tuned for it. Phase 2.
- **Upload, delete, rename, move history.** Not recorded at all today. Phase 2, and it
  requires emitting the events first.
- **Recent downloads and recently viewed lists.** Same dependency.

The web dashboard in v1 therefore shows: used, quota, remaining, plan, backup bytes,
recent files by `created_at`, starred files, duplicate reclaimable bytes, and share
link performance. Every one of those is a real server number.

### J.3 How bytes actually move on the web

**Upload.** Compute SHA-256 in a Web Worker by streaming `File.slice()` chunks through
an incremental hasher, because `crypto.subtle.digest` has no streaming API and cannot
hash a multi-gigabyte file without loading it into memory. Then presign, `PUT` to R2
with progress from `XMLHttpRequest.upload` (the `fetch` API still has no upload
progress), then commit. Files under 100 MB may fall back to `/v1/uploads/direct` if R2
CORS is unavailable, but nothing larger can, because Cloudflare caps the proxied body.

**Download and preview.** A browser cannot attach an `Authorization` header to a
navigation, an `<img src>`, or a `<video src>`. So every byte-serving URL on the web
must go through `?resolve=1` first: call it with the bearer token, receive
`{"url": "..."}`, then hand that presigned URL to the browser. This works today,
production has `DOWNLOAD_REDIRECT` defaulted on and R2 configured, and it also means
the API box never proxies web media. Presigned GET URLs live 6 hours, so the client
should cache them per file and refresh on 403.

---

## K. Web Sitemap

Served at **`app.byteboxapp.com`**. The marketing site keeps `byteboxapp.com` and the
public `/s/:token` share page stays exactly where it is.

| Route | Purpose | Access |
|---|---|---|
| `/login` | Phone OTP and email sign-in, registration | public |
| `/verify-email` | 6-digit code gate | signed in, unverified |
| `/choose-username` | Handle selection, skippable | signed in, auto handle |
| `/` | Dashboard | signed in |
| `/files` | Browser at root | signed in |
| `/files/f/:folderId` | Browser in a folder | signed in |
| `/files/:fileId` | Preview overlay on the browser | signed in |
| `/recent` | Recent uploads | signed in |
| `/starred` | Starred | signed in |
| `/search?q=&kind=&from=&to=&min=&max=` | Search results | signed in |
| `/shared` | Own share links and their stats | signed in |
| `/trash` | Recycle bin | signed in |
| `/storage` | Usage, breakdown, duplicates, largest files | signed in |
| `/activity` | Activity feed. **Not built until the endpoint exists.** | signed in |
| `/notifications` | Filtered inbox | signed in |
| `/settings/profile` | Name, username, bio, avatar | signed in |
| `/settings/security` | Password, sessions, delete account | signed in |
| `/settings/plan` | Plan and quota, read only | signed in |
| `/settings/referral` | Invite code and stats | signed in |
| `*` | Not found | any |

---

## L. Page-by-Page UI Specification

Every page states its components, data, and its three states. The rule throughout: an
empty state names the next action, a loading state uses skeletons that match the final
layout, and an error state offers a retry that actually retries.

### `/login`
Components: brand mark, method tabs (Phone, Email), phone field with country code,
OTP entry with resend timer, email and password fields, referral code field on the
create-account tab, Google button once configured.
Data: `POST /v1/auth/msg91/verify`, `/register`, `/login`.
Empty: n/a. Loading: button spinner, fields locked. Error: inline field errors from
the API envelope, with `429` surfaced as a countdown rather than a red failure.
Mobile: single column, full width, numeric keypad for OTP.

### `/` dashboard
Components: storage card (used, remaining, ring), quick upload drop zone, recent files
strip, starred strip, share performance card, duplicate reclaim prompt if
`reclaimable_bytes > 0`.
Data: `/v1/me`, `/v1/files/recent?limit=12`, `/v1/files/starred`, `/v1/shares`,
`/v1/files/duplicates`.
Empty: a single "Upload your first file" panel replacing the strips. Loading: card
skeletons. Error: per-card retry so one failure does not blank the page.
Mobile: cards stack, strips scroll horizontally.

### `/files`
Components: breadcrumb, view toggle, sort control, type filter chips, new folder
button, upload button, file table or grid, selection bar, context menu, details panel,
global drop overlay.
Data: `GET /v1/files[?folder=]` with the new pagination and sort params.
Empty: "This folder is empty" with upload and new folder actions. Loading: ten skeleton
rows. Error: "Could not load your files" with retry, matching the app's wording.
Mobile: table collapses to a two-line list, details panel becomes a bottom sheet,
selection bar docks to the bottom.

### `/files/:fileId` preview
Components: type-appropriate viewer (image, video with poster and captions, audio, PDF,
text), title bar, download, share, rename, delete, details toggle, next and previous.
Data: `GET /v1/files/{id}`, then `?resolve=1` on `content`, `stream` or `poster`.
Empty: n/a. Loading: poster with spinner. Error: "Preview unavailable" with a download
button, which is also the deliberate state for unsupported types.
Mobile: full screen, swipe to dismiss.

### `/search`
Components: query box, facet row (type, date presets Today/Week/Month, size Large),
results list, active-filter chips with clear.
Data: `GET /v1/files/search`.
Empty: "Start typing to search" before a query, "No files match your filters" after.
Loading: skeletons. Error: retry.
Note: results are capped at 200 until pagination lands, and the UI must say so rather
than imply completeness.

### `/shared`
Components: link cards with file name, thumbnail, permission, expiry, and real view,
save and download counts; copy; revoke with confirmation.
Data: `GET /v1/shares`, `DELETE /v1/shares/{token}`.
Empty: "You have not shared anything yet". Loading: skeletons. Error: retry.

### `/trash`
Components: list of trashed files and folders, restore, delete forever, empty bin, a
banner stating the 30-day auto-purge.
Data: `GET /v1/files/trash`, `/restore`, `?permanent=1`, `/files/trash/empty`.
Empty: "Recycle bin is empty". Destructive actions always confirm.

### `/storage`
Components: usage ring, used/quota/remaining figures, breakdown by type, file count,
largest files, duplicates with reclaimable bytes, plan card.
Data: `/v1/me`, `/v1/me/storage` (new), `/v1/files/duplicates`, `/v1/plans`.
Degraded mode: until `/v1/me/storage` exists, the breakdown, count and largest-files
blocks are simply not rendered.

### `/settings/*`
Profile: name, username with live availability, bio, avatar upload and remove.
Security: change password, session list with user agent and revoke, revoke all, delete
account behind a typed confirmation.
Plan: current plan, quota, and a note that upgrades happen in the Android app.
Referral: code, copy, invited count, earned storage.

---

## M. User Flows

**New phone user**: `/login` → phone → MSG91 widget → code → verified → account created
→ `/choose-username` (skippable) → `/` with an empty-state dashboard.

**New email user**: `/login` → create account → registered and signed in → forced to
`/verify-email` → code → `/choose-username` → `/`.

**Returning user**: `/login` → rail → `/`. A valid refresh cookie skips `/login`
entirely on next visit.

**Upload**: drag files onto any page → queue appears → hash → presign → PUT with
progress → commit → file appears in the current folder and storage updates. Duplicates
complete instantly and are labelled as such.

**View**: `/files` → click a row → preview overlay → download, share, rename or delete
from the same surface.

**Download**: click download → `?resolve=1` → presigned URL → browser download. A
`file.downloaded` event is recorded server-side automatically.

**Share**: select a file → Share → choose permission, optional password, expiry, and
download cap → link created and copied → visible in `/shared` with live counts.

**Search**: `/` or `/files` → search box → type → results with facets → open, download
or act.

**Delete and restore**: delete moves to `/trash` → restore returns it to its folder, or
delete forever purges and refunds quota.

**Logout**: header menu → logout → refresh token revoked server-side, cookie cleared,
memory cleared, redirect to `/login`.

---

## N. Security

**Never trust the client.** Every endpoint the web calls is already scoped by
`owner_id` in SQL, and that is the real control. The web adds no authorization logic of
its own; UI gating is cosmetic.

**Token handling.** Access token in memory only, never in `localStorage` or
`sessionStorage`. Refresh token in `HttpOnly; Secure; SameSite=Lax`. Rotation is
already enforced server-side, so a stolen refresh token is single-use and its reuse
after rotation fails closed.

**CSRF.** The cookie-authenticated surface is only the three web-auth endpoints, all
POST. Add a double-submit CSRF token to them. Every other request authenticates with a
bearer header, which is inherently immune.

**XSS.** React escapes by default. No `dangerouslySetInnerHTML` anywhere. File names
are user input and are rendered as text everywhere, never interpolated into HTML or
into a URL without encoding. A strict CSP: `default-src 'self'`, `img-src 'self'
https://*.r2.cloudflarestorage.com data:`, `media-src` the same, `connect-src 'self'
https://api.byteboxapp.com https://*.r2.cloudflarestorage.com` plus MSG91's widget
origin, `script-src 'self'` plus the MSG91 widget, `frame-ancestors 'none'`,
`object-src 'none'`.

**Presigned URL hygiene.** Presigned GET URLs are capability tokens with a 6-hour life.
Keep them in memory, never in the address bar for a page that could be bookmarked or
shared, and never log them.

**Upload validation.** The server already verifies the SHA-256 by re-reading the object
from R2 before creating a blob row, which is what stops a client poisoning the
content-addressed store. Client-side MIME sniffing is a UX affordance only. Quota is
server-enforced on every path.

**Rate limits.** Already present per IP on every auth endpoint. The web should surface
`429` as a wait, and must not auto-retry OTP requests.

**Transport and headers.** HTTPS only, HSTS, `X-Content-Type-Options: nosniff`,
`Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` denying
camera, microphone and geolocation since the web app needs none of them.

**Session expiry and logout.** Logout revokes server-side, not just locally. A `401`
that survives one refresh clears everything and returns to `/login`.

**What must not leak**: the MSG91 server authkey (server only, the widget token is a
different, client-safe credential), the internal admin token, R2 credentials, any other
user's data. Note that `GET /v1/users/{id}/avatar` is deliberately public and
low-sensitivity; that is an existing product decision, not a regression.

---

## O. Responsive Design

| Breakpoint | Sidebar | Header | File view | Details | Upload panel |
|---|---|---|---|---|---|
| ≥1280 desktop | fixed 240px | search inline | table, all columns | docked right 320px | bottom-right card |
| 1024–1279 laptop | fixed 200px | search inline | table, fewer columns | overlay drawer | bottom-right card |
| 768–1023 tablet | icon rail | search icon | grid default | full-height drawer | bottom sheet |
| <768 mobile | off-canvas drawer | search full-width on focus | two-line list | bottom sheet | collapsed bar |

Preview is full-bleed below 1024. Modals become bottom sheets below 768. The selection
bar docks to the bottom on mobile and floats above the table on desktop. Tap targets
stay at 44px minimum. The mobile web is a real target, not an afterthought, because
share links open there constantly, but it is explicitly not trying to replace the app.

---

## P. Technical Architecture

**Frontend.** Vite, React 19, TypeScript, Tailwind v4, React Router 7, TanStack Query
5, `lucide-react`. This is not a new stack choice; it is exactly what `web/` and
`admin/` already use, so there is nothing new to learn or maintain.

Structure, as a third Vite app in the monorepo:

```
webapp/
  src/
    lib/        api client, auth, types, format, hooks
    features/   files, upload, preview, share, search, storage, settings, auth
    components/ table, grid, sidebar, modal, sheet, dropzone, skeletons
    routes/     one file per route
    workers/    sha256 hashing worker
```

State: TanStack Query owns all server state, keyed per resource, invalidated on
mutation. Local UI state is component-level. No Redux. The upload queue is the one
piece of genuinely global client state and lives in a single context.

API layer: one typed client wrapping `fetch`, with the same interceptor behaviour as
Dio: attach bearer, on `401` refresh once with single-flight, retry once, else sign
out. Error envelopes parse into a typed `ApiError {code, message, status}`.

Uploads: a queue with bounded concurrency (3 files), per-file state machine of
`hashing → presigning → uploading → committing → done | failed`, cancellation via
`AbortController` and `XMLHttpRequest.abort`, and a `beforeunload` warning while
transfers are live.

Preview: a registry keyed by `kind` plus extension, with an explicit
`PreviewUnavailable` fallback that offers download.

**Backend.** No new service. Additive endpoints only, in the existing `httpapi`
package, following existing conventions: sqlc queries in
`api/internal/store/queries/`, goose migrations, handlers on `Deps`.

**Infrastructure.** Same Hetzner box, same Caddy. A new vhost for
`app.byteboxapp.com` serving the built SPA with SPA fallback, deployed by the same
`rsync dist/` pattern the other two front-ends already use. Cloudflare in front,
caching hashed assets immutably and never caching `index.html`. R2 keeps serving media
directly. No CDN change, no new database, no new queue.

---

## Q. Database and Data Model

### Q.1 Existing, relevant

`users` (id, email, phone, password_hash, display_name, username, avatar_url, bio,
plan, **quota_bytes**, **used_bytes**, email_verified, phone_verified, status,
last_active_at, timestamps), `plans` (id, name, quota_bytes, max_file_bytes,
speed_unthrottled, price_inr, features), `auth_identities` (provider, subject),
`refresh_tokens` (token_hash, user_agent, expires_at, revoked_at), `folders` (owner,
parent, name, deleted_at), `blobs` (**sha256 PK**, size_bytes, object_key,
storage_backend, mime, **refcount**), `files` (owner, folder, name, blob_sha256,
size_bytes, kind, status, starred, poster_key, teaser_key, stream_key, subtitle_key,
duration_s, backed_up_at, deleted_at, timestamps), `shares` (token, file_id, folder_id,
password_hash, permission, expires_at, max_downloads, download_count, view_count,
save_count, revoked_at), `notifications`, `email_verifications`, `referrals`, `events`
(user_id, name, source, props JSONB, created_at, day), `user_activity_daily`,
`daily_metrics`.

### Q.2 Proposed changes

**None required for v1.** Every v1 feature reads existing columns.

Phase 2, for activity and per-file usage, pick one of two approaches:

*Option A, derive from events.* No schema change. Add
`CREATE INDEX idx_events_file ON events ((props->>'file_id'), created_at DESC)` so
per-file lookups are not a sequential scan. Cheapest, and correct as long as retention
on `events` is long enough.

*Option B, denormalise onto files.* Add `view_count INT`, `download_count INT`,
`last_viewed_at TIMESTAMPTZ`, `last_downloaded_at TIMESTAMPTZ` to `files`, incremented
in `trackDownload`. Faster reads, but a write on every playback start and a schema
change on the hottest table.

**Recommendation: Option A.** The event log already exists, already has the data for
downloads, and adding events for the other verbs is a one-line call per handler.

---

## R. API Requirements

### R.1 Existing, reused unchanged

Listed in section I.5. Roughly 60 endpoints, all already live.

### R.2 New endpoints

| # | Endpoint | Purpose | Phase |
|---|---|---|---|
| 1 | `GET /v1/me/storage` | `{total_bytes, file_count, by_kind:[{kind, bytes, count}]}` for the caller | 1 |
| 2 | `GET /v1/files?folder=&limit=&cursor=&sort=&order=` | Pagination and server sort. Defaults reproduce today's behaviour | 1 |
| 3 | `GET /v1/files/search?...&limit=&cursor=&sort=&order=` | Same, replacing the hard `LIMIT 200` | 1 |
| 4 | `POST /v1/auth/web/session` | Body `{refresh_token}` from any existing rail; sets the HttpOnly cookie, returns access token and CSRF token | 1 |
| 5 | `POST /v1/auth/web/refresh` | Reads the cookie, rotates, re-sets it, returns a new access token | 1 |
| 6 | `POST /v1/auth/web/logout` | Revokes and clears the cookie | 1 |
| 7 | `GET /v1/activity?cursor=&limit=` | Caller's activity from `events`, shaped for display | 2 |
| 8 | `POST /v1/downloads/zip` | Async multi-file zip, returns a job id then a link | 2 |
| 9 | `POST /v1/uploads/multipart/{start,part,complete,abort}` | Resumable large uploads | 2 |
| 10 | `GET /v1/files/{id}/stats` | Per-file views and downloads | 2 |

### R.3 Modified endpoints

| Endpoint | Change | Compatible? |
|---|---|---|
| `GET /v1/files`, `/v1/files/search` | Optional pagination and sort params | Yes, defaults unchanged |
| `POST /v1/auth/google` | Accept an audience list | Yes, superset |

### R.4 Config and infrastructure changes

| Change | Where | Blocking |
|---|---|---|
| R2 bucket CORS for the web origin | Cloudflare R2 | **Yes, day one** |
| `ALLOWED_ORIGINS` += web origin | `/srv/bytebox/.env` | Yes |
| `GOOGLE_CLIENT_IDS` set for Android and Web | env | Only for the Google rail |
| `MSG91_OTP_TEMPLATE_ID` set | env | Only if using the server OTP fallback |
| `SMTP_FROM` moved to a ByteBox address | env | No, but do it |
| Caddy vhost for the web app | `/etc/caddy/sites/` | Yes |

### R.5 Server events to add (Phase 2)

`file.uploaded {file_id, kind, bytes, source}`, `file.deleted {file_id, permanent}`,
`file.restored`, `file.renamed {from, to}`, `file.moved`, `file.copied`,
`share.created {type}`, `share.saved`. All via the existing fire-and-forget
`emitEvent`, so none of them can slow a request.

---

## S. Error, Loading and Empty States

| Case | Detection | UX |
|---|---|---|
| Invalid OTP | `401 invalid_token` / `bad_otp` | Inline under the field, code cleared, focus returned |
| Expired OTP | same | "That code expired" plus an enabled Resend |
| Too many OTP attempts | `429` | Countdown on the button, no auto-retry |
| Wrong password | `401 bad_credentials` | One message for both fields, never "no such user" |
| Email already registered | `409 email_taken` | Inline with a "sign in instead" link |
| Suspended account | `403 account_suspended` | Full-page explanation with a support link |
| Session expired | `401` surviving one refresh | Silent redirect to `/login` with a return path |
| Network failure | fetch rejection | Toast plus retry, queries retry twice with backoff |
| Backend unavailable | `5xx` | Page-level "ByteBox is having trouble" plus retry |
| Storage full | `413 quota_exceeded` | Blocking dialog with what was blocked and a link to `/storage` |
| File too large | plan `max_file_bytes` | Rejected client-side before hashing, with the limit named |
| Upload failed mid-transfer | PUT rejection | Row marked failed with Retry; honest that it restarts |
| Browser refresh during upload | `beforeunload` | Native warning; queue is not persisted in v1 |
| Multiple tabs | n/a | Each tab has its own queue; server dedup makes a collision harmless |
| Duplicate filename | `409 file_exists` | On rename, inline error; on upload, silent auto-suffix as the server does |
| Unsupported preview type | kind registry miss | "Preview unavailable" plus Download |
| File not found or deleted | `404` | "This file is no longer available" plus back to files |
| Unauthorized file access | `404` by design | Same as not found; ownership is never confirmed to a stranger |
| Empty account | zero files | Dashboard becomes a single upload invitation |
| Empty folder | zero children | "This folder is empty" plus upload and new folder |
| No search results | empty array | "No files match your filters" plus a clear-filters action |
| Empty trash | zero | "Recycle bin is empty" |
| No shares | zero | "You have not shared anything yet" plus how to |
| No activity | Phase 2 | Only shipped once real events exist |

Loading is always a skeleton shaped like the result, never a centred spinner on a blank
page, because the file table's shape is predictable and layout shift is the main
perceived-slowness culprit here.

---

## T. Performance Strategy

The honest constraint: **the API has no pagination on file listings today**, so
performance work starts on the server, not the client.

- **Pagination and cursors** on listings and search, item 2 and 3 in R.2. This is the
  single highest-impact change for a user with thousands of files.
- **Virtualised rows** once a list exceeds roughly 200 items, so a 5,000-file folder
  renders 30 DOM nodes.
- **Server-side sort**, because sorting client-side is only correct when the client
  holds every row, which stops being true the moment pagination lands.
- **Thumbnails** come from `/poster?resolve=1`, are lazy-loaded with
  `IntersectionObserver`, and their presigned URLs are cached in memory per file id for
  the 6-hour validity window. Files without a poster get a type icon, never a full
  image download.
- **Never download a file to preview it.** Images and video stream from R2 by URL. Text
  preview requests a bounded range only.
- **Query caching**: TanStack Query with a 30-second stale time on listings, immediate
  invalidation on mutation, and optimistic updates for star, rename and delete.
- **Bundle**: route-level code splitting, the hashing worker loaded on first upload
  only, and no chat, market or story code in the bundle at all, which is most of the
  app's weight gone by construction.
- **Uploads**: three concurrent files, hashing off the main thread, and progress from
  real XHR events rather than a fake animation.

Not doing: a service worker, offline mode, or an IndexedDB mirror. None are justified
by the product yet.

---

## U. Implementation Phases

**Phase 0, one to two days. Prove the blockers before committing.**
Configure R2 CORS and prove a browser `PUT` to a presigned URL succeeds. Confirm the
MSG91 widget is enabled for web. Add the web origin to `ALLOWED_ORIGINS`. Decide the
final hostname. If R2 CORS cannot be configured, stop and re-plan the upload story.

**Phase 1, one week. Auth and the shell.**
Web auth cookie endpoints, the typed API client with refresh and retry, sign-in by
phone and by email, registration, email verification, username gate, app shell with
sidebar and routing, protected routes, logout.

**Phase 2, one and a half weeks. Files.**
Browser with table and grid, breadcrumbs, folder operations, rename, move, copy, star,
delete, trash with restore and purge, multi-select and bulk actions, context menus,
keyboard shortcuts, details panel. Server-side pagination and sort land here.

**Phase 3, one and a half weeks. Transfers and preview.**
Hashing worker, upload queue with drag and drop and folder upload, progress, cancel,
retry, dedup path, downloads via `resolve=1`, preview for image, video, audio, PDF and
text, and the explicit unavailable state.

**Phase 4, one week. Sharing, search, storage.**
Share creation with all options, shared-links manager with revoke, search with facets,
storage page including the new aggregate endpoint, duplicates, notification inbox,
referral page, plan page.

**Phase 5, half a week. Settings and profile.**
Profile, avatar, username, password, sessions, account deletion.

**Phase 6, one week. Hardening.**
CSP and security headers, an authorization pass proving no endpoint trusts the client,
error and empty state sweep, responsive pass at all four breakpoints, accessibility
pass, performance pass against a seeded thousand-file account, cross-browser check.

**Phase 7, two to three days. Ship.**
Caddy vhost, Cloudflare rules, deploy pipeline matching `web/` and `admin/`, smoke
tests against production, staged rollout.

**Phase 8, separate project. The Phase 2 backend items.**
Activity feed with its new events, per-file stats, multipart resumable upload, ZIP
download, and Razorpay web billing if paid upgrades on web are wanted.

Total for a shippable v1: **roughly six to seven weeks** of one focused engineer,
assuming Phase 0 clears.

---

## V. Final Scope Checklist

**Will be built.** Phone OTP and email sign-in, registration, email verification,
username gate, session refresh and logout, session management, password change,
profile and avatar, file browser with folders, full file operations, recycle bin,
multi-select and bulk actions, drag-and-drop and picker uploads including folders,
upload queue with progress cancel and retry, dedup uploads, downloads, image video
audio PDF and text preview, share links with password expiry and caps, shared-links
manager, search with facets, duplicates, storage page, filtered notifications,
referral, read-only plan, full responsive layout, security hardening.

**Will not be built.** Chat in any form, channels in any form, stories, stickers,
contacts, blocks, reports, presence, the realtime WebSocket, marketplace and wallet and
earn and withdrawals, camera-roll backup, AdMob, Play Billing purchase, push
notification registration, the force-update gate, Byte AI, ZIP browsing, Office
rendering, offline mode.

**Backend only, never exposed on web.** Admin surface, internal stats, bot ingest,
RevenueCat and Razorpay webhooks, transcode worker, janitor and retention sweeps,
analytics rollups.

**Phase 2.** Activity feed and its events, per-file view and download stats, resumable
multipart uploads, ZIP download, Web Push, Razorpay web billing.

---

## Recommended ByteBox Web Scope, Approval Required

### Build
Sign-in by phone OTP and email with registration, email verification and username
selection. A file browser with folders, rename, move, copy, star, delete, recycle bin
and restore. Drag-and-drop and picker uploads including whole folders, with a queue,
progress, cancel, retry and instant dedup. Downloads and in-browser preview for images,
video, audio, PDF and text. Share links with permission, password, expiry and download
caps, plus a manager showing real view, save and download counts. Server-backed search
with type, date and size facets. A storage page with authoritative usage and duplicate
reclaim. A filtered notification inbox, referral stats, and a read-only plan page.
Account settings covering profile, avatar, password, sessions and deletion.

### Do Not Build
Chat, channels, stories, stickers, contacts, blocks, reports, presence and the realtime
hub. Marketplace, ByteCoin wallet, watch-to-earn and withdrawals. Camera-roll backup,
AdMob, Play Billing purchases, FCM device registration, the mobile version gate, Byte
AI, ZIP browsing, Office document rendering.

### Reuse
The entire existing backend for storage: about 60 endpoints across auth, account,
files, folders, uploads, shares, notifications, referrals and meta. The exact
authentication contract, unchanged: MSG91 widget verification, email and password,
JWT plus rotating opaque refresh tokens, and the `401` refresh-and-retry behaviour. The
dedup upload protocol of hash, presign, PUT, commit. The `?resolve=1` presigned URL
protocol for every byte the browser touches. The existing Vite, React 19, TypeScript
and Tailwind stack used by `web/` and `admin/`, and the existing Caddy and rsync deploy
pattern.

### Modify Backend
1. R2 bucket CORS policy for the web origin, GET PUT HEAD. **Blocking.**
2. `ALLOWED_ORIGINS` += the web origin.
3. Optional pagination and sort on `GET /v1/files` and `/v1/files/search`, defaults
   unchanged so the app is untouched.
4. New `GET /v1/me/storage` returning a per-kind aggregate and file count.
5. Three additive web-auth endpoints that set and rotate an HttpOnly refresh cookie.
6. `VerifyGoogle` to accept an audience list, and set the env var, if the Google rail
   is wanted.
7. Phase 2: `GET /v1/activity`, the eight new server events, per-file stats, multipart
   resumable upload, ZIP download.
8. Housekeeping while nearby: move `SMTP_FROM` off `hello@unfyltered.com`, and confirm
   whether `plans.max_file_bytes` is enforced on upload.

### New
Drag-and-drop upload, a desktop keyboard and context-menu model, a sortable resizable
file table, in-browser PDF and text preview, a details side panel, a storage breakdown
page, an activity feed (Phase 2), a persistent upload panel with speed and time
remaining, and multi-file ZIP download (Phase 2).

### Questions and Unknowns
1. **Is the MSG91 widget enabled for the web channel?** The Flutter SDK path is
   verified; the browser path is not. This decides whether phone OTP ships in web v1.
2. **Can R2 bucket CORS be configured on this account?** Everything above 100 MB
   depends on it. Prove it in Phase 0.
3. **Hostname**: `app.byteboxapp.com`, or a path on `byteboxapp.com`? A path needs no
   CORS change at all.
4. **Is `plans.max_file_bytes` enforced server-side on upload?** I found no
   enforcement. If it is genuinely unenforced, a browser can drop a 20 GB file into a
   free account.
5. **Do we want paid upgrades on web?** Razorpay is an explicit 501 stub with the
   comment "the web rail was never built". Play Billing cannot work in a browser.
6. **How long should `events` be retained?** It determines whether the activity feed
   can be built on the event log or needs denormalised counters.
7. **Should the shared public share page move into the web app** or stay on the
   marketing site? Recommendation: stay, it is tuned for conversion.

### Dependencies to resolve before development starts
R2 CORS proven. MSG91 web channel confirmed. Hostname decided. `ALLOWED_ORIGINS`
updated. DNS and a Caddy vhost prepared. And, separately from this project but worth
flagging: **production is currently running 13 API files that differ from git**, 250
lines that exist only on the box. Adding a fourth front-end to that deployment story
without first reconciling it is asking for a lost hotfix.

### Recommended build order
Phase 0 blockers, then auth and shell, then the file browser, then transfers and
preview, then sharing search and storage, then settings, then hardening, then ship. The
backend additions land inside the phase that needs them: pagination and sort with the
browser, the storage aggregate with the storage page, the web-auth endpoints with auth.

---

**Awaiting approval. No production code will be written until this scope is signed
off.**
