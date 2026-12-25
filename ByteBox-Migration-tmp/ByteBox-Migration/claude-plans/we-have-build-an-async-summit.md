# ByteBox — Gap-Closure Master Plan (verified 2026-06-22, DB v6)

## Context

The goal is a TeraBox-class cloud-storage platform fused with a Telegram-style social layer. This plan
re-verifies the **full requirement document** (storage §1–18 + social Modules 1–19) against the **live
codebase** (not the stale in-repo `REQUIREMENTS_GAP.md`, which predates this session's chat build), then
sequences the remaining work. Three Explore agents verified every feature in code; two architect agents
designed the two committed tracks against the real schema/handlers.

**Where we actually are:**
- **Document A (cloud storage): ~80% done and production-shaped.** The hard parts are live.
- **Document B (messaging core): ~45% (was 0%).** This session shipped 1:1 + group chat, a WebSocket hub
  (Valkey fan-out, reconnect), typing, presence (online/last-seen), read state, channels (public/private,
  posts, subscribe, discover, post→subscriber inbox+push, membership-gated attachments), user lookup, and a
  Telegram-pixel-matched UI — all deployed and cross-tested (42/42 multi-device API checks, 3-sim live demo).
- **Heavy/platform: ~5%, greenfield.**

**User's chosen direction (this turn):** run **two tracks in parallel now** — (1) finish & ship the storage
product, (2) deepen the social/messaging layer — plus commit to **voice/video calls** as the one heavy bet.
**Explicitly deferred as future bets:** web file-manager panel, desktop sync app, admin panel, observability
stack, bots, mini-apps, Telegram bot integration, stories, heavy AI (OCR/face/ASR/translation), revenue
marketplace, multi-region scaling.

---

## Verified state — the honest map

**Document A — DONE & LIVE:** auth (email / phone-OTP-MSG91 / Google / Apple), profile + remove-avatar +
sessions, home dashboard, upload (all formats incl. apk/exe `app` kind, single/multi/**folder**, instant
dedup probe, queue), file manager (open/download/rename/move/copy/delete/favorite/preview/**multi-select +
bulk**/filter), folders (create/rename/delete/move/share UI), faceted search (q/kind/from/to/min/max size),
shares (public/password/expiry, view+download analytics, revoke, save-loop), recycle bin (restore FILE /
30-day janitor / empty), referrals (5 GiB/side), auto-backup (photos/videos), 720p stream + resume + speed +
fullscreen, image zoom/rotate, audio play/background.

**Document A — GAPS:** sorting; on-device download manager; resumable/chunked (tus) upload + retry +
background; HLS quality ladder (only 720p, no 240p–1080p ABR); **real billing/IAP** (Razorpay is a 501 stub +
no webhook verify, no `payments` table, no billing history); **forgot-password**; username; restore-FOLDER
endpoint + folder copy/color/stats; image slideshow + gallery prev/next; audio playlist/shuffle/repeat;
notification triggers (upload-failed / download-complete / link-opened / sub-expiry) + delete-notification;
version/force-update gate; 2FA + login history/alerts; doc scanner; folder-share content enumeration;
wifi-only backup enforcement + document/WhatsApp categories.

**Document B — DONE & LIVE:** 1:1 + group chat (text + file attachments), WebSocket hub + reconnect, typing
fan-out, presence (online/last-seen), read state (`last_read_seq`), channels (create/post/subscribe/discover/
public+private, post→subscriber inbox+push, membership-gated attachments), user lookup, channel discovery,
Telegram-styled UI.

**Document B — GAPS:** delivery status (sent/delivered/seen); reactions; reply/forward/edit/delete/pin;
scheduled messages; **Saved Messages**; stickers/GIF; group admin RBAC (ban/mute/remove/promote) +
polls/quizzes; channel scheduled + **auto-post engine** + comments + reactions + multi-admin + analytics;
message/group search; presence recording-status + privacy controls; contacts/social-graph; trust & safety
(report/block).

**Deferred (out of scope this cycle):** §19 admin panel, §20 super-admin, §22 Prometheus/Grafana, §23
Telegram bot integration, §24 web file-manager, §25 desktop app, §26 heavy AI, M12 bots, M13 mini-apps, M16
stories, M26 marketplace, §28 multi-region/autoscale.

---

## Strategy

Three workstreams. Tracks 1 and 2 run **in parallel from day one**; Track 3 (calls) starts as soon as a
backend slot frees up and runs independently (it only reuses the hub + push, no messaging-phase dependency).
Ship-blockers for an App Store / Play submission are marked **[BLOCKER]**.

> **Two implementation decisions, recommended defaults (change at kickoff if desired):**
> - **Plans:** keep **free = 1 TB**; set **premium = 5 TB** (not literal "unlimited" — Apple dislikes
>   unlimited claims and it's hard to defend on R2 cost). One-row `plans` data change.
> - **Email transport** (needed for forgot-password + expiry mail): add **Resend or AWS SES** in a new
>   `internal/mailer/`. No SMTP today.

---

## TRACK 1 — Finish & Ship the Storage Product

Sub-phases P0 → P1 → P2. The MVP-to-submit set is **P0 + the [BLOCKER] items in P1**.

### P0 — Quick wins (additive, no new infra) — ~3–4 dev-days
- **Sorting** (name/size/date, asc/desc): sort client-side in `files_screen.dart` first (root list is fully
  loaded); add `?sort&dir` to `files.sql` list queries + `handleListFiles` for paginated folders.
- **Single-file download action**: "Save to device" row in `file_actions.dart` via `dio.download` + range
  (server already serves ranges) — bridges UX before the full manager (P1.2).
- **username**: migration `ADD COLUMN username TEXT UNIQUE` + `SetUsername`/`GetUserByUsername`, surface in
  `userJSON` + `handleUpdateMe` (409 on collision), profile-edit field.
- **restore-folder** endpoint (mirror `handleRestoreFile`, walk `collectFolderSubtree`) + **delete-notification**
  (`DELETE /v1/notifications/{id}` + swipe-to-dismiss).
- **Notification triggers** (server-side): shared-link-opened in `handleViewShare`, subscription-expiry via a
  daily janitor sweep (upload-failed / download-complete are device-local, handled in P1.2).

### P1 — Real backend (substantive) — ~12–18 dev-days
- **[BLOCKER] Billing / IAP** (~4–5d, highest risk — **start App Store Connect + Play Console product setup on
  day 1**): Apple/Google **reject** selling storage via non-IAP processors, so the mobile "Go Premium" button
  MUST use **StoreKit / Play Billing**. New `payments` table (history) + `POST /v1/billing/iap/verify` (Apple
  StoreKit2 JWS / Google Play Developer API → `SetUserPlan`, idempotent on original-transaction-id) + Apple
  ASSN v2 / Google RTDN server notifications for expiry/downgrade. Fix Razorpay (verify `X-Razorpay-Signature`
  HMAC — the current hole) for **web only**. `GET /v1/billing/history`. Rewrite `pricing_screen.dart`
  `_startPremium` (today a "coming soon" snackbar) to the store sheet. Files: `billing_handlers.go`, new
  `payments.sql`, `config.go`, `pricing_screen.dart`, `pubspec.yaml` (`in_app_purchase`).
- **On-device download manager** (~2d): add **`background_downloader`** (native URLSession/WorkManager,
  survives app-kill, pause/resume/cancel, progress, completion notification, batch; auto-issues range
  requests). New `lib/features/download/` + download row in `file_actions.dart` + bulk-download from the
  multi-select bar. Server **batch/zip** endpoint streams `archive/zip` of requested ids (owner-checked).
- **Resumable/chunked upload (tus)** (~3d): the `upload_sessions` table + "Phase 2" comment are waiting.
  Hand-rolled tus subset `POST/HEAD/PATCH /v1/uploads/tus[/{id}]` staging chunks (R2 multipart) → on
  completion reuse `commitFile`/quota/`detectKind`. Client chunked uploader with retry/backoff resuming from
  the `HEAD` offset; **reuse `background_downloader` for background upload too** (avoid a second background
  framework). Gate files >100 MB (also the Cloudflare proxy cap).
- **HLS multi-quality ladder** (~2–3d): worker `internal/video/video.go` → ffmpeg ladder (240/480/720/1080) +
  master `.m3u8`; populate `video_renditions` (add `UpsertRendition`); serve via signed media URLs (key
  already in config — HLS players can't attach bearer headers per segment). Quality picker next to the speed
  control in `video_player_screen.dart`; keep `stream.mp4` fallback. Register the new asynq task in
  `cmd/worker/main.go`.
- **[BLOCKER] Forgot-password** (~1.5d): `internal/mailer/` + Valkey reset-token (reuse `auth/otp.go` TTL
  pattern) + `POST /v1/auth/password/reset-request|reset-confirm` (always-200 to avoid enumeration; revoke all
  refresh tokens on reset) + "Forgot password?" UI.
- **Folder copy (recursive)** + **color/icon/statistics** (~1.5d): `POST /v1/folders/{id}/copy` reusing the
  BFS + `IncrementBlobRefcount` (zero-copy, like file copy); `GET /v1/folders/{id}/stats`; color/icon columns.
- **[BLOCKER] Version gate** (~0.5d): public `GET /v1/version` (min_supported/latest/status) + `package_info_plus`
  check in `RootGate._load()` → force-update / maintenance screens (the `_Splash` widget is the hook).

> **[BLOCKER] Also verify two App-Store gaps not in the requirements list:** in-app **account deletion**
> (Apple 5.1.1(v)) and **Sign in with Apple** present whenever Google sign-in is offered on iOS
> (`VerifyApple` currently returns `ErrNotImplemented`). Confirm/close both before submission.

### P2 — Fast-follow (post-submission updates) — ~7–10 dev-days
Image slideshow + gallery pager; audio playlist/shuffle/repeat via `just_audio`+`audio_service`; 2FA (TOTP via
`pquerna/otp` + `login_events` + new-device alert); wifi-only backup (`connectivity_plus`) + document/WhatsApp
categories; folder-share content enumeration (browsable folder share + recursive save); doc scanner
(`cunning_document_scanner` → multi-page PDF).

---

## TRACK 2 — Deepen the Social / Messaging Layer

Rides the existing spine. **Invariants reused, never rebuilt:** delivery = `hub.Publish`/`PublishMany` on
`rt:user:*` (new features = new `type` values, no new Valkey channels except calls); monotonic seq under row
lock; inbound frames via `SetInboundHandler`; async via `notify()`/`pushToUser` + asynq `ProcessAt`. Every DB
change is a new goose migration `0007…`, then `sqlc generate` (never hand-edit `internal/store/gen`). All new
UI uses `tg_theme.dart` primitives; all live updates flow through the single `realtimeProvider` stream.

**Phase 0b — Contacts + block list (load-bearing, do first, ~1.5d).** `relationships(user_id, peer_id, kind
contact|blocked)` + endpoints; `IsBlocked` hook in `handleCreateConversation`/`handleSendMessage`. Unlocks
presence-privacy (Phase 6) and trust & safety (Phase 9).

**Phase 1 — Delivery status sent/delivered/seen (~2d).** `conversation_members.last_delivered_seq` (mirror of
read); client sends a `delivered` inbound frame on receipt → server bumps + publishes a `receipt` event to the
sender. `_MetaLine` already renders `done_all`; map to ✓ / ✓✓-grey / ✓✓-blue.

**Phase 2 — Reactions (~2.5d).** `message_reactions` + `post_reactions`; toggle endpoints; `reaction` WS event;
hydrate in `messageJSONFull`/`channelPostJSONFull` (batched, no N+1); reaction chips + long-press picker.

**Phase 3 — Reply / forward / edit / delete / pin (~4d).** One migration (`messages` cols `reply_to_id`,
`forward_from_*`, `edited_at`, `is_deleted` + `conversation_pins`). Reply/forward ride the `message` event;
edit/delete/pin add `message_edited`/`message_deleted`/`pin` events. **Build the long-press/swipe bubble menu
once here — reactions (P2) and report (P9) reuse it.**

**Phase 4 — Scheduled messages + Saved Messages (~3.5d).** First extract a reusable `deliverMessage()` from
`handleSendMessage`. Scheduled = `scheduled_messages` table + `asynq.ProcessAt` task (new `internal/chatjobs/`,
registered in worker mux). Saved Messages = `conversations.kind='self'` singleton via
`GetOrCreateSelfConversation`; files sent there already surface in the Files UI ("anything sent becomes
storage"); a pinned "Saved Messages" entry reuses `ChatThreadScreen` unchanged.

**Phase 5 — Group admin RBAC + polls/quizzes (~5d).** Enforce existing `conversation_members.role` via a
`requireConvRole` helper; add member add/remove/ban/mute/promote + `membership` WS event.
`polls`/`poll_options`/`poll_votes`; polls ride the `message` event with a poll payload; `vote` event updates
tallies.

**Phase 6 — Presence recording-status + privacy (~2d).** Generalize the typing frame to
`activity {state: typing|recording_audio|recording_video|none}`. `user_privacy` table; `handleUserPresence`
consults `relationships` (everyone/contacts/nobody). Depends on 0b.

**Phase 7 — Channels advanced (~8d).** Extract `deliverChannelPost()` + add an **asynq periodic scheduler** to
the worker (reused by analytics + auto-post). Scheduled posts (`scheduled_posts` + `ProcessAt`); comments
(`post_comments` + `post_comment` event + sheet); post reactions (from P2); multi-admin CRUD (mirror P5 RBAC);
**auto-post engine** (`autopost_rules` + recurring `autopost:tick`: source→dest, random/sequential, batch_size,
delay via staggered `ProcessAt`, rate via a Valkey token-bucket); analytics (`post_views` unique +
`channel_daily_stats` rollup task + `GET /v1/channels/{id}/analytics`).

**Phase 8 — Search everything (~2d).** Postgres FTS: generated `body_tsv` on `messages`/`channel_posts` + GIN;
trigram on `conversations.title`/`channels.title|handle`. `GET /v1/search?q=&scope=messages|channels|groups|all`,
membership-scoped.

**Phase 9 — Trust & safety minimum (~1d, [BLOCKER] for public-channel launch — Apple 1.2).** `reports` table +
`POST /v1/reports`; block from 0b; admin review via existing `/internal` token routes; Report/Block added to
the P3 long-press menu.

**Phase 10 — Stickers / GIF (~2–3d, lowest priority).** **Don't build a sticker backend now.** GIFs via a
server-side **Tenor proxy** (`/v1/gifs/search`, key off-device) → send as a self-hosted file. Stickers = static
image attachments with an `is_sticker` flag + a small first-party pack. Picker behind the composer
`emoji_emotions` icon.

**Recommended messaging order:** 0b → 1 → 2 → 3 → 4 → 5 → 9 (unblocks public launch) → 8 → 6 → 7 → 10.
**Effort:** ~6–7 engineer-weeks.

---

## TRACK 3 — Voice / Video Calls (the one committed heavy bet)

**SFU decision: self-host LiveKit on netsphere-prod, portable to LiveKit Cloud.** Single Go binary, reuses
Valkey for room state, first-party `livekit_client` Flutter SDK, JWT tokens that map onto the existing
`internal/auth` pattern, identical API self-hosted vs Cloud (flip later when volume justifies). Raw
`flutter_webrtc` is rejected (no SFU → N² bandwidth kills group calls on one box); mediasoup/Janus lack a
first-party Flutter SDK. **TURN is mandatory** (LiveKit's embedded TURN/TURNS on 443 with the existing cert) —
~20–30% of mobile users fail 1:1 without it.

**Signaling split:** LiveKit owns media/SDP/ICE; the **existing WS hub owns only call lifecycle** —
`call_invite|accept|decline|cancel|end` events via `PublishMany`, offline ringing via `pushToUser` +
**CallKit/ConnectionService** (`flutter_callkit_incoming`). Do **not** push ICE through the hub.

**Backend scaffold (shared):** LiveKit Go SDK for token minting + webhooks; `calls` + `call_participants`
tables; `calls_handlers.go` (`POST /v1/calls`, `/{id}/token`, `/decline`, `/end`, `POST /webhooks/livekit`
signature-verified). Flutter `lib/features/calls/` (`call_service.dart` listening on the realtime stream,
`incoming_call_screen.dart`, `call_room_screen.dart`).

**Phasing (strict order, each unlocks the next):**
- **C1 — 1:1 audio + video** (~5–7d): full scaffold + 2-party room + mute/camera + CallKit + **TURN setup**.
- **C2 — Group voice, stage mode / raise-hand** (~4d): LiveKit roles (speaker/listener), `raise_hand` /
  `speaker_granted` events.
- **C3 — Group video + screen-share** (~4–5d): grid layout; iOS broadcast-extension screen-share is the long pole.
- **C4 — Channel live streaming** (deferred / optional, ~1–2wk): LiveKit Egress (RTMP/LL-HLS) — likely the
  point to flip to LiveKit Cloud (single-box egress won't scale).

**Effort:** C1–C3 ≈ 4–5 engineer-weeks; C4 +2 weeks if pursued.

---

## Global sequencing

```
TRACK 1 (storage)  ── P0 (days 1–4) → P1 [billing+forgot-pw+version = BLOCKERS] (days 4–11) → P2 fast-follow
TRACK 2 (social)   ── 0b → 1 → 2 → 3 → 4 → 5 → 9 (gates public launch) → 8 → 6 → 7 → 10
TRACK 3 (calls)    ── B0 LiveKit+TURN → B2 tokens+call_invite → C1 → C2 → C3   (parallel; starts when a slot frees)

Shared refactors to land early:  deliverMessage()  ·  deliverChannelPost() + asynq periodic scheduler  ·  requireRole helper
Load-bearing:  0b unlocks 6 & 9   ·   P3 bubble menu reused by P2 & P9   ·   billing store-setup starts day 1 (lead time)
```

**First app submission = Track-1 P0 + the [BLOCKER] set** (billing/IAP, forgot-password, version gate, account
deletion, Sign in with Apple) — a complete, monetizable storage app with chat/channels as a live bonus.
**Public-channel launch** additionally requires Track-2 Phase 9 (report/block).

---

## Verification (per phase)

- **Storage:** on-box curl of every new endpoint (sort, tus create/HEAD/PATCH→commit, zip, folder copy/restore,
  `/billing/iap/verify` with sandbox receipts, `/version`, reset-request/confirm) with quota/refcount
  invariants intact; HLS master + rungs play in the app with the quality picker; download manager survives
  app-kill (pause/resume); migration-before-binary on netsphere-prod with a Down path.
- **Social:** extend the existing 3-client A/B/C WebSocket harness (already 42/42) with assertions for each new
  event type — `receipt`, `reaction`, `message_edited|deleted`, `pin`, poll `vote`, `membership`,
  scheduled-dispatch, auto-post tick, `post_comment`, FTS search, presence-privacy gating, block→DM-403.
- **Calls:** 1:1 connect across **two real devices** through TURN (sims can't exercise NAT/CallKit), invite/
  accept/decline lifecycle, mute/camera, then group join/leave/roles.
- **Each track:** `flutter analyze` + `flutter test` green; never ship a phase without its assertions.

## Critical files (where the work concentrates)

- `internal/httpapi/router.go` — every new route registers here.
- `internal/httpapi/billing_handlers.go` + new `internal/store/queries/payments.sql` — the [BLOCKER] billing rewrite.
- `internal/video/video.go` + `cmd/worker/main.go` — HLS ladder + new asynq tasks (scheduled dispatch,
  auto-post tick, analytics rollup) + the periodic scheduler.
- `internal/realtime/hub.go` — the fan-out spine; new WS `type`s + call lifecycle ride `Publish`/`PublishMany`.
- `internal/httpapi/chat_handlers.go` + `channels_handlers.go` — reactions, reply/forward/edit/delete/pin,
  receipts, scheduled/saved, comments, analytics, and the `deliverMessage()`/`deliverChannelPost()` refactors.
- `lib/core/api_client.dart` + `lib/features/{files,download,upload,billing,chat,calls}/` — every client call;
  `lib/features/chat/realtime.dart` consumes each new WS `type` and hosts the calls provider.
- New: `internal/mailer/`, `internal/httpapi/{tus_handlers,download_handlers,calls_handlers,version_handlers}.go`,
  `lib/features/{download,calls,scanner}/`.
