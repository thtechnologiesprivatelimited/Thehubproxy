# ByteBox Gap Report — Implementation vs. Full Requirements

## 1. Executive Summary

ByteBox today is **two products fused into one spec, of which only the first exists**. Document A (the TeraBox-class cloud storage product) is largely built and production-shaped; Document B (the Telegram + Discord-style social/platform layer) is almost entirely greenfield.

**Document A — Cloud Storage (≈170 tracked features across §1–§28):**

| Status | Count | Share |
|---|---|---|
| ✅ Done | ~95 | ~56% |
| 🟡 Partial | ~40 | ~24% |
| ❌ Missing | ~35 | ~20% |

**Overall Document A completeness: ~70%** (weighting partials at half). The backend is the strong half — 60 REST endpoints, content-addressed dedup, video transcode, shares with analytics, referrals, quota/plans, FCM, soft-delete + janitor, search, sessions. The gaps cluster on the **client edges** (folder CRUD UI, multi-select, download manager, sort), a handful of **never-finished server features** (chunked/tus upload, HLS multi-quality, billing), and **admin/observability** (no admin panel, no Prometheus).

**Caveat on the ~70% figure:** this tally counts all ~170 features in the denominator but four whole sections — **§23 Telegram Integration, §24 Web Panel, §25 Desktop App, and §26 AI Features** — were originally folded into the roadmap rather than scored section-by-section. They are now broken out in Section 2. Together they add ~27 features of which only **~1 is done** (duplicate-file detection, §26), so the true Document A picture is slightly less "done" than the headline implies: the §24 web panel and §25 desktop app are effectively unbuilt and must be visible in the completeness picture, not just the appendix.

**Document B — Telegram + Platform layer (≈110 tracked features across M1–M27):**

| Status | Count | Share |
|---|---|---|
| ✅ Done | ~22 | ~20% |
| 🟡 Partial | ~14 | ~13% |
| ❌ Missing | ~74 | ~67% |

**Overall Document B completeness: ~25%**, and that number is misleading — every "done" in Document B is a storage feature that overlaps Document A (M3 Cloud Storage, M9 Sharing, M10/M11 streaming, M20 Referral, M21 Premium, M25 Database storage tables). **The actual messaging/social/platform surface — chat, saved messages, groups, channels, auto-post, voice chat, video calls, stories, status, bot platform, mini-app platform, marketplace, heavy AI — is 0% built.** There is no WebSocket server, no WebRTC, no `messages`/`chats`/`groups`/`channels`/`bots`/`mini_apps`/`stories` tables anywhere in migrations `0001`–`0004`, and zero Telegram references across all three repos.

**Honest framing:** ByteBox is a near-complete TeraBox clone that needs a few weeks of edge-polish and a couple of real backend features (resumable upload, billing) to ship as a storage product. The Telegram/social/platform half is not "partially done" — it is a separate, unbuilt product that happens to share an auth system and a blob store. Treating Document B as "20% done" overstates it; the infrastructure it depends on (realtime transport, SFU, bot runtime, app sandbox) does not exist.

---

## 2. Document A — Section by Section

### §1 Splash · §2 Auth · §3 Profile

**§1 Splash**

| Feature | | Note |
|---|---|---|
| App logo on splash | ✅ | `main.dart` `_Splash` (l.185–215) renders logo medallion + wordmark |
| Auto-login token verification | ✅ | `RootGate` watches `sessionProvider`; refresh-rotation backs it (`auth_handlers.go:handleRefresh`) |
| Load user settings | 🟡 | Only onboarding/consent/auth flags loaded; no general preferences store |
| Version / force-update check | ❌ | No `/v1/version` endpoint; no update gate in `_Splash` |
| Server status check | ❌ | No public health ping; `/internal/stats` is token-gated only |

**§2 Auth**

| Feature | | Note |
|---|---|---|
| Email login | ✅ | `auth_screen.dart`→`POST /v1/auth/login` |
| Password show/hide | ✅ | `_obscure` toggle (l.319–329) |
| Multi-device login | ✅ | Per-session `refresh_tokens`; `GET /v1/me/sessions` |
| Access + refresh tokens | ✅ | JWT HS256 24h + opaque SHA256 refresh w/ rotation, 60-day |
| Phone login | 🟡 | Backend OTP fully built; app `_phoneAuthEnabled` hardcoded `false` (l.42) |
| Google login | 🟡 | `POST /v1/auth/google` ready; **no Google button in app** |
| OTP verify | 🟡 | Backend done; UI gated behind disabled phone path |
| Store device info | 🟡 | Only User-Agent + platform; no IP/device-name/OS/geo |
| Forgot password / reset | ❌ | No reset endpoint (only authed `POST /v1/me/password`); no UI |
| Device verification | ⚠️🟡 | **Status conflict — see note below.** `device_tokens` is FCM-only; no trusted-device/challenge flow. §27/M24 score the same capability `partial`; reconciled verdict is partial. |
| Login history | ❌ | No `login_events` table; sessions are current-state only |
| **users fields** | ✅×11 | `id, email, phone, password_hash, avatar_url, quota_bytes, used_bytes, plan, referral_code, created_at, updated_at` all present (some renamed vs spec) |
| users field: `username` | ❌ | No unique-handle column; only `display_name` |

> **Cross-section status conflict — Device verification.** This capability is scored `missing` here (§2) but `partial` in §27 Security and M24. It is one capability, not two. **Reconciled verdict: 🟡 partial** — `device_tokens`/sessions exist, but there is no trusted-device model. The split scoring is a report artifact, not two separate features.

**§3 Profile**

| Feature | | Note |
|---|---|---|
| Display name / email / avatar / storage / membership | ✅ | `account_screen.dart` identity card + storage viz; `GET /v1/me` |
| Edit name / change password / change avatar | ✅ | `PATCH /v1/me`, `POST /v1/me/password`, `POST /v1/me/avatar` |
| Logout / manage devices | ✅ | `POST /v1/auth/logout`; `sessions_screen.dart` + `/v1/me/sessions` |
| Phone display/edit | 🟡 | `users.phone` exists in payload but not surfaced/editable in UI |
| View login sessions | 🟡 | Active sessions only, no historical log |
| Username | ❌ | Not in schema or `/v1/me` |
| Remove avatar | ❌ | Upload/change exist; no clear-avatar path |

### §4 Home · §5 Upload

**§4 Home**

| Feature | | Note |
|---|---|---|
| Storage card | ✅ | `home_screen.dart` storage ring |
| Quick action: upload file | ✅ | Upload FAB → `upload_sheet.dart` → `POST /v1/uploads/direct` |
| Quick action: backup photos | ✅ | `_ActionTile 'Backup'`→`BackupScreen` |
| Recent uploaded | ✅ | `GET /v1/files/recent` |
| Quick action: create folder | 🟡 | `POST /v1/folders` exists; **no create-folder UI** |
| Recent shared | 🟡 | `/v1/shares` data exists; not surfaced on home dashboard |
| Upload folder / scan document / recent downloaded | ❌ | No directory picker, no doc scanner, no download history |

**§5 Upload**

| Feature | | Note |
|---|---|---|
| Formats jpg/png/webp/gif, pdf/docx/xlsx, zip/rar/7z | ✅ | Direct multipart stores any blob; kind classification |
| Single upload | ✅ | `pickFiles()` → `/v1/uploads/direct` (256 MB) |
| Formats mp4/mkv/mov/avi | 🟡 | Any video stored; transcode verified for mp4/mov, **mkv/avi container compat unverified** |
| Formats apk/exe | 🟡 | Stored as generic `other`; **no distinct apk/exe kind or install handling** |
| Background upload | 🟡 | In-foreground progress only; no WorkManager continuation |
| Upload states | 🟡 | Only uploading/failed/done; no pending/paused |
| Multiple / folder / drag-drop upload | ❌ | Single-file picker; no directory traversal; web has no upload UI |
| Pause/resume/cancel · chunk · resume · queue · retry | ❌ | `upload_sessions` (tus) schema exists but **"Phase 2", not routed**; no client chunking/queue/retry |

### §6 File Manager · §7 Folders

**§6 File Manager**

| Feature | | Note |
|---|---|---|
| Open / rename / share / move / delete / star / view details | ✅ | `file_actions.dart` + `PATCH/DELETE /v1/files/{id}`, `POST /v1/shares` |
| Filtering (by type) | ✅ | `files_screen.dart` All/Images/Videos/Docs/Audio/Other |
| Metadata display | 🟡 | Files have no `updated_at`/modified column; 4 of 5 fields shown |
| Download file | 🟡 | `GET /v1/files/{id}/content` (range) but in-app stream only; no save-to-device |
| Copy file | ⚠️🟡 | **Source verdicts disagree.** §6/API-inventory verdict = `partial` (app Copy action recorded ABSENT); M3 verdict = `done` (app `file_actions.dart:166-176` present). Endpoint `POST /v1/files/{id}/copy` exists either way. Not silently resolved — the two verdicts conflict and the inventory note directly contradicts M3. |
| File preview | 🟡 | Video poster/teaser + image/audio viewers; no doc/image thumbnail API |
| Sorting · multi-select · bulk actions | ❌ | Fixed `ORDER BY created_at DESC`; no selection mode |

**§7 Folders**

| Feature | | Note |
|---|---|---|
| Unlimited nested folders | ✅ | `folders.parent_id` self-FK; cycle guard @256 depth |
| Create / rename / delete / move folder | 🟡×4 | **All backend-complete** (`POST/PATCH/DELETE /v1/folders`) but **no app UI** |
| Share folder | 🟡 | `shares` accepts `folder_id`, but public view **doesn't enumerate folder contents** |
| Copy folder | ❌ | No recursive folder-copy endpoint |
| Folder color / icons / statistics | ❌ | No color/icon columns; no per-folder aggregation |

### §8 Video · §9 Image · §10 Audio

**§8 Video**

| Feature | | Note |
|---|---|---|
| Online streaming | ✅ | `GET /v1/files/{id}/stream` 720p |
| Resume watching | ✅ | `video_player_screen.dart` persists position |
| Play/pause | ✅ | Controller + tap overlay |
| Speed control | 🟡 | Cycles 0.75–1.5x; 0.5x/2.0x ends unverified |
| Playback history · subtitles · quality selection · fwd/back skip · fullscreen | ❌ | No history feed; no SRT/VTT; single 720p (`video_renditions` defined, not served); slider only, no ±10s; no orientation/fullscreen |

**§9 Image**

| Feature | | Note |
|---|---|---|
| Fullscreen / zoom / rotate | ✅ | `_ImageViewer` `InteractiveViewer` + quarterTurns |
| Share image | ✅ | `POST /v1/shares` |
| Download image | 🟡 | Original served; no save-to-device |
| Slideshow · prev/next | ❌ | Single-image viewer, no gallery paging |

**§10 Audio**

| Feature | | Note |
|---|---|---|
| Online playback / background / play-pause | ✅ | `audio_player_screen.dart` platform player |
| Playlist · shuffle · repeat · next/previous | ❌ | Single-track only (±15s intra-track skip is not track-nav) |

### §11 Search · §12 Share · §13 Download · §14 Recycle Bin

**§11 Search**

| Feature | | Note |
|---|---|---|
| By file name / file type | ✅ | `GET /v1/files/search` ILIKE + kind facet |
| Filter image/video/doc/audio/archive | ✅ | kind chips |
| By date / by size / advanced ranges | 🟡 | **Backend supports from/to + min/max**; app exposes only "This week" + "50MB+" toggles |
| Search by folder name | ❌ | Query targets `files.name` only |

**§12 Share**

| Feature | | Note |
|---|---|---|
| Public link / generate / copy / revoke | ✅ | `POST/DELETE /v1/shares`; web `/s/:token` |
| Password / expiry / set-password / set-expiry | ✅ | `password_hash` (bcrypt), `expires_at` |
| Analytics: views / downloads / creation date | ✅ | `view_count`, `download_count`, `created_at` |
| Private link | 🟡 | Token-unguessable only; no recipient/account-scoped access |
| Analytics: unique visitors | ❌ | Only raw counters; no per-visitor dedup |

**§13 Download**

| Feature | | Note |
|---|---|---|
| Normal download / resume (HTTP range) | ✅ | `http.ServeContent` Accept-Ranges |
| Fast download | 🟡 | `speed_unthrottled` flag exists but **not wired to content path**; rate-limit is IP-based |
| Batch download · download states · pause/resume/cancel | ❌ | No zip/multi endpoint; no on-device download manager at all |

**§14 Recycle Bin**

| Feature | | Note |
|---|---|---|
| Restore file / permanent delete / 30-day retention / empty bin | ✅ | `POST /v1/files/{id}/restore`, `?permanent=1`, `janitor.go` daily sweep, `trash/empty` |
| Restore folder | 🟡 | Folder+subtree soft-deletes, but no `RestoreFolder` query/endpoint |

### §15 Notifications · §16 Premium · §17 Referral · §18 Auto-Backup

**§15 Notifications**

| Feature | | Note |
|---|---|---|
| Storage-limit-reached / mark read / mark all read | ✅ | quota notification + `PATCH .../read`, `read_all` |
| Shared-link-opened | 🟡 | Notifies on **save**, not on view/open |
| Upload-complete · upload-failed · download-complete · subscription-expiry · delete-notification | ❌ | No triggers emitted; no `DELETE /v1/notifications/{id}` |

**§16 Premium**

| Feature | | Note |
|---|---|---|
| Free plan | 🟡 | 1TiB + limited-speed, but `ads:false` (spec wants ads); throttle unwired |
| Premium plan | 🟡 | **Unlimited (-1), not the spec's 5TB**; no "priority servers" infra. (Note: M21 "More storage" scores this same plan ✅ done — see reconciliation note.) |
| Upgrade plan | 🟡 | Pricing UI exists; `POST /v1/billing/razorpay/subscribe` returns **501** |
| Subscription management | 🟡 | `subscriptions` schema + 200-stub webhook; no real lifecycle |
| Billing history | ❌ | No `payments`/`invoices` table or screen |

### §17 Referral

| Feature | | Note |
|---|---|---|
| Generate code / invite / track / 1-invite reward / total / earned-storage | ✅ | `GET /v1/referrals`, 5 GiB/side via `AddQuotaBytes` |
| Bonus for multiple / successful-vs-invited | 🟡 | Flat linear 5 GiB; no tiers; no pending-vs-redeemed split |

### §18 Auto-Backup

| Feature | | Note |
|---|---|---|
| Photos / videos categories / auto-backup / start-pause-resume | ✅ | `backup_screen.dart` + `backup_controller` |
| Documents category | 🟡 | Set is photos/videos/screenshots/downloads; no docs |
| WiFi-only / mobile-data | 🟡 | `wifiOnly` persisted but **no connectivity check enforces it** |
| WhatsApp-media / select-backup-folder | ❌ | No WhatsApp source; no custom folder picker |

### §19 Admin · §20 Super-Admin · §21 API · §22 Arch · §23 Telegram · §24 Web Panel · §25 Desktop · §26 AI · §27 Security · §28 Scalability

**§19 Admin Panel** — ❌ across the board (search user, ban/unban, adjust storage, admin file ops, abuse reports). Only `POST /v1/admin/notify` + `/internal/stats` (X-Internal-Token) exist. `users.status` and `AddQuotaBytes` exist as building blocks but no admin endpoint/UI. **No admin web app exists** (`bytebox-web` is marketing-only).

**§20 Super Admin** — Broadcast notification ✅ (`/v1/admin/notify`). Everything else ❌: server monitoring, analytics, server restart, maintenance mode (no flag/middleware).

**§21 API** — Nearly complete:

| | |
|---|---|
| ✅ | `/login /register /logout /refresh-token /upload /download /delete /rename /move /copy /share /create-folder /delete-folder /rename-folder /move-folder /profile /update-profile /change-password` (18/19) |
| ❌ | `/forgot-password` — no unauthenticated reset route |

**§22 Storage Arch** — ✅ Flutter app, React web, Go backend (Node/Nest intent substituted), PostgreSQL, Valkey/Redis, S3/R2, asynq (RabbitMQ intent substituted), Cloudflare CDN. ❌ Grafana+Prometheus (Loki JSON logs only).

**§23 Telegram Integration** — ❌ **entirely unbuilt, all 8 features missing.** Upload-from-Telegram, send-to-Telegram, generate-share-link-via-Telegram, upload-through-bot, and the four bot commands (bot login / upload-management / download-management / storage-info) have **zero implementation and zero Telegram references in any repo**. This section is not scored anywhere else; it surfaces only obliquely as "M1 Telegram login" in Document B. There is no bot service, no webhook, no Telegram account linking.

**§24 Web Panel** — ❌ **near-zero; the entire web-panel requirement is unbuilt.** `bytebox-web` is a marketing site only. Of 8 features: web upload, web download, web folder-management, web streaming, real-time sync, drag-and-drop, and web multi-select are all `missing`; only **web share-management is 🟡 partial** (the public `/s/:token` share view). The §22 "React web ✅" row refers to the marketing shell existing as a deploy target — it does **not** mean the web file-manager panel exists.

**§25 Desktop App** — ❌ **all 4 features missing.** No desktop application, no auto-sync, no desktop background upload, no folder monitoring. Exists only as a roadmap line item; nothing is built.

**§26 AI Features** —

| Feature | | Note |
|---|---|---|
| Duplicate file detection | ✅ | `GET /v1/files/duplicates` + Byte AI surfaces exact-hash duplicates. **This is the one shipped ✅ in §23–§26** and was previously buried in the roadmap. |
| Smart categorization | 🟡 | Byte AI on-device metadata/extension matcher; no ML content model |
| AI search assistant | 🟡 | Intent-matcher over metadata; no LLM/network/content-reading |
| OCR (text-in-images/PDF) · face recognition · similar-image (perceptual hash) | ❌ | None built; current dedup is **exact SHA256 only**, not perceptual |

**§27 Security**

| Feature | | Note |
|---|---|---|
| Active devices / logout other devices | ✅ | `GET /v1/me/sessions`, `DELETE .../{id}`, `revoke_all` |
| Device verification / login alerts | 🟡 | FCM tokens + sessions exist; password-change notify only, no new-login alert, no trusted-device model. **(Device verification is scored `missing` in §2 Auth — reconciled verdict is 🟡 partial; see §2 note.)** |
| E2E encryption · 2FA · suspicious-activity · security logs | ❌ | **No client-side crypto** (marketing claim only, conflicts with cross-user dedup); no TOTP/SMS 2FA; no IP/geo/fingerprint anomaly; no audit log |

**§28 Scalability** — 🟡 Supports-millions (horizontal shape, unvalidated), multiple-storage-servers (pluggable backend, single per deploy), CDN (R2 edge, no cache rules on stream). ❌ Load balancing, auto-scaling, multi-region (single docker-compose box).

---

## 3. Document B — Module by Module

### M1 Auth · M2 Home · M3 Cloud Storage (the overlap zone — mostly done)

**M1 Auth** — Email ✅, OTP login ✅, multi-device ✅, session mgmt ✅, active-sessions ✅, logout-all ✅. Phone 🟡 (backend ready, UI disabled), Google 🟡 (no button), device-management 🟡 (sessions ≠ trusted devices). **Telegram login ❌, QR login ❌** (entirely new).

**M2 Home** — Recent files ✅, cloud-storage usage ✅, upload-file action ✅. Create-folder 🟡 (`createFolder()` wired but no button), recent-uploads 🟡. **All social entries ❌:** recent chats, joined channels, joined groups, saved messages, new-chat/new-group/new-channel/create-bot actions, upload-folder.

**M3 Cloud Storage** — Strongest module. ✅ upload, delete, restore, move, **copy** (app `file_actions.dart:166-176` — note: §6/API-inventory verdict records "Copy ABSENT/partial", which **contradicts** this `done` verdict; the conflict is unresolved, see §6), rename, favorite, download(🟡 stream-only). 🟡 chunked/resumable (tus schema, Phase 2), background-upload (in-app only), multi-upload (single picker). ❌ upload-queue, auto-retry.

### M4 Chat · M5 Saved Messages — **0% built**

**M4 Chat** — ❌ **all 15 features**: 1:1 chat, text/voice/video messages, file+media in chat, stickers, GIF, reactions, forwarding, edit, delete, reply, pin, scheduled, sent/delivered/seen. No `messages`/`conversations` tables, no WebSocket/SSE anywhere.

**M5 Saved Messages** — ❌ personal cloud chat, save notes, save links, "anything sent becomes storage." Files **are** saved (🟡) but not as a saved-messages chat surface; no note/link message types.

### M6 Groups · M7 Channels · M8 Auto-Post — **0% built**

**M6 Groups** — ❌ all: public/private groups, unlimited messages, **voice chat, video chat, live streaming** (no WebRTC/SFU; only VOD transcode), polls, quizzes, reactions, file-sharing, admin ban/mute/remove/pin/permissions (no per-entity RBAC, only one global internal token).

**M7 Channels** — ❌ all 11: public/private channels, unlimited subscribers, scheduled/auto posts, polls, reactions, comments, multiple admins, post analytics, subscriber analytics, auto-forward. No channel tables.

**M8 Auto-Post** — ❌ all: source/dest channel, scheduled posting, random selection, batch posting, rate/delay config. (asynq exists but is transcode-only.)

### M9 Sharing · M10 Video · M11 Audio (overlap — mostly done)

**M9 File Sharing** — Direct sharing ✅, expiry links ✅. Public/private/password 🟡 (password+permission, no per-recipient ACL), analytics 🟡 (no unique-visitor metric).

**M10 Video Streaming** — Stream-without-download ✅, resume ✅, speed ✅. Quality 240p-4K 🟡 (single 720p; `video_renditions` master/360/720/1080 defined, **not generated/served**). Playback-history ❌, subtitles ❌.

**M11 Audio Streaming** — Online player ✅, background ✅. Playlist ❌, repeat ❌, shuffle ❌.

### M12 Bot Platform · M13 Mini-App Platform — **0% built**

**M12 Bot Platform** — ❌ all 7: create bots, auto-reply, auto-posting, file management, download/upload manager, group/channel management, dashboard stats. No `bots` table, no bot runtime/sandbox.

**M13 Mini-App Platform** — ❌ all 5: create mini-apps, embedded apps, payment integration (first-party billing is itself a 501 stub), login integration (no OAuth authz-server), app store browse/install/manage.

### M14 Voice Chat · M15 Video Call · M16 Stories · M17 Status — **0% built**

| Module | Status |
|---|---|
| M14 Voice Chat (group/channel, stage mode, join/leave/mute/raise-hand) | ❌ all — no WebRTC SFU/signaling |
| M15 Video Call (1:1, group, screen-share, camera-switch) | ❌ all — no peer connection/signaling |
| M16 Stories (image/video/text, privacy ACLs, view/reaction analytics) | ❌ all — no stories table, no social graph |
| M17 Status (online, last-seen, typing, recording, privacy) | ❌ all — no presence service/persistent connection |

### M18 Search · M19 Download Mgr · M20 Referral · M21 Premium

**M18 Search Everything** — Search files ✅. ❌ search users/messages/groups/channels/bots/mini-apps (none of those entities exist).

**M19 Download Manager** — ❌ queue, pause, retry, speed-info. Resume 🟡 (server HTTP-range supports it; no client manager issues range requests). No on-device download manager.

**M20 Referral** — Invite friends ✅, earn storage ✅. Earn-premium ❌ (depends on billing).

**M21 Premium** — More storage ✅ (**note: this scores the same plan that §16 "Premium plan" scores 🟡 partial — the plan is unlimited `-1`, not the spec's 5TB, with no priority servers; the two sections are unreconciled and the ✅ here is the optimistic read**). Faster up/down 🟡 (`speed_unthrottled` defined, not enforced), no-ads 🟡 (no ad system to gate — no-op). Premium badge ❌, priority servers ❌.

### M22 Admin · M23 Super-Admin · M24 Security · M25 Database · M26 Revenue · M27 AI

**M22 Admin** — ❌ manage users/groups/channels/bots/reports/storage, ban users, suspend channels. Manage-files 🟡 (owner-scoped only, no admin cross-user). Only broadcast-notify exists.

**M23 Super Admin** — ❌ all: user stats, revenue stats (no billing), upload/download stats, server health, storage health (no Prometheus, Loki logs only).

**M24 Security** — Session mgmt ✅. Device-verification 🟡 (tracking only — **same capability §2 Auth scores `missing`; reconciled to partial**), login-alerts 🟡 (password-change only). ❌ 2FA, encrypted chats, secret chats, self-destruct messages (all need messaging + real crypto).

**M25 Database**

| ✅ Present | ❌ Missing |
|---|---|
| users, files, folders, uploads(`upload_sessions`), notifications, referrals, devices(`device_tokens`), sessions(`refresh_tokens`) | chats, messages, groups, channels, channel_posts, bots, mini_apps, stories, downloads, payments |
| subscriptions 🟡 (schema present, **never written** — billing is stub) | |

**M26 Revenue** — Premium subscription 🟡 (501 stub, no payment ever processed). ❌ additional-storage purchase, ads, sponsored channels/posts, mini-app marketplace, bot marketplace.

**M27 Future AI** — AI chat assistant 🟡 / AI search 🟡 / auto-categorization 🟡 (Byte AI is on-device metadata intent-matcher, no LLM/network/content-reading; `summarize()` returns "coming soon"). ❌ file organization, video recommendations, channel recommendations, translation, voice-to-text. (Duplicate-file detection is shipped ✅ — scored under §26.)

---

## 4. The Remaining Work, Prioritized

### (a) Quick wins / finish-the-edges — **~2–4 weeks, 1 engineer**

These are mostly UI gaps over already-built backends. High ROI, low risk.

- **Wire existing backends to app UI:** create/rename/delete/move folder (`POST/PATCH/DELETE /v1/folders` all ready), Copy action (`/v1/files/{id}/copy`), recent-shared strip on home (`/v1/shares` ready). — *days*
- **Flip phone auth on:** set `_phoneAuthEnabled=true` (`auth_screen.dart:42`), configure `MSG91_AUTHKEY` server-side. Backend OTP is complete. — *hours + QA*
- **Add Google Sign-In button:** SDK + button → existing `POST /v1/auth/google`. — *1–2 days*
- **Full search facets in UI:** date pickers (today/month/custom) + size-range slider — backend `from/to/min_size/max_size` already there. — *1–2 days*
- **Sorting + multi-select + bulk actions:** selection model in `files_screen.dart`; loop existing single-id endpoints. — *3–5 days*
- **Apk/exe distinct-kind handling:** classify apk/exe as their own file kind (currently bucketed as generic `other`), surface install/open affordance. — *1–2 days*
- **mkv/avi transcode verification:** confirm mkv/avi container compat in the transcode path (only mp4/mov verified today); add container coverage to the ladder/tests. — *2–3 days*
- **Folder-share content enumeration:** make the public share view enumerate folder contents (`shares` already accepts `folder_id`; public view currently doesn't list children). — *1–2 days*
- **Smaller polish:** remove-avatar action, restore-folder query+endpoint, delete-notification endpoint, video ±10s skip + fullscreen orientation, audio playlist/repeat/shuffle, wire `wifiOnly` to a connectivity check, surface phone on profile, enforce `speed_unthrottled` on the content path. — *1–2 weeks total*

### (b) Real storage features still missing — **~6–10 weeks, 1–2 engineers**

Genuine engineering, not just wiring.

- **Chunked/resumable upload (tus):** `upload_sessions` schema exists with `tus_id`/`offset_bytes` but the handler is commented "Phase 2" and unrouted. Stand up tusd-style endpoint + client chunked uploader + upload queue + retry/backoff. — *2–3 weeks*
- **HLS multi-quality:** `video_renditions` table (master/360p/720p/1080p) is defined but **never generated or served**. Add multi-bitrate ffmpeg ladder + master playlist serving + player quality picker. — *2 weeks*
- **Real billing / IAP:** `POST /v1/billing/razorpay/subscribe` returns 501; webhook ignores body. Wire Razorpay + Apple/Google IAP → `SetUserPlan` on success, add `payments` table + billing history + subscription lifecycle (expiry notifications). — *2–3 weeks*
- **On-device download manager:** queue + pause/resume/cancel + progress, issuing HTTP-range requests (server already supports ranges via `ServeContent`), plus batch/zip endpoint. — *1–2 weeks*
- **Document scanner** (edge-detect + multi-page PDF), **doc/image thumbnail API**, **folder upload** (directory picker + recursive tree), **background upload** (WorkManager/BGTask continuation). — *2 weeks*
- **2FA** (TOTP/SMS enrollment), **forgot-password** flow (reset-request + reset-confirm), **login-event audit log** + alerts. — *1–2 weeks*
- **§24 Web file-manager panel + real-time sync:** `bytebox-web` is marketing-only; build the authenticated web panel — login + file browser + upload dropzone (drag-and-drop) + **web multi-select** + in-browser player + folder management + download. Add **real-time sync (WebSocket/SSE)** so the web panel reflects changes live. These are distinct §24 `missing` line items, not a sub-bullet of admin. — *3–4 weeks*
- **§25 Desktop app + sync:** desktop client (Electron/Tauri/Flutter-desktop) with **auto-sync, background upload, and folder monitoring** (fsnotify watcher + change-feed). All four §25 features are unbuilt. — *separate 3–4 weeks*
- **Admin web panel:** user search (`GetUserByEmail/Phone` exist), ban/quota-adjust (`users.status`, `AddQuotaBytes` exist), cross-user file ops, abuse-report queue, RBAC. — *3–4 weeks*
- **Observability:** Prometheus instrumentation + Grafana dashboards. — *1 week*

### (c) The Telegram social layer — **~5–8 months, 2–3 engineers**

This is **net-new infrastructure that does not exist in any repo.** Nothing here is partial.

- **Realtime messaging service** — the foundational dependency. WebSocket gateway (presence, fan-out, typing/receipts), new tables (`chats`, `messages`, `conversations`, membership), message store with ordering/pagination, delivery receipts (sent/delivered/seen). Unlocks M4 chat, M5 saved messages, M17 status. — *6–8 weeks for a solid 1:1 + group text core*
- **Rich messaging features** on top: voice/video messages, stickers, GIF, reactions, forward/edit/delete/reply/pin, scheduled messages. — *4–6 weeks*
- **Groups & Channels** (M6/M7): membership + roles/RBAC, public/private visibility, channel posts, subscribers, comments, polls/quizzes, post + subscriber analytics. — *6–8 weeks*
- **Auto-post engine** (M8): scheduler over channels (source/dest, random selection, batch, rate/delay). — *2 weeks*
- **Voice chat + video calls** (M14/M15): **WebRTC SFU** (mediasoup/LiveKit/Janus) + signaling server + TURN/STUN; rooms, stage mode, raise-hand, 1:1 + group calls, screen-share, camera switching. This is the single heaviest infra item. — *8–12 weeks*
- **Live streaming** (M6): RTMP/WebRTC ingest + LL-HLS playout. — *3–4 weeks*
- **Stories** (M16): TTL stories, social graph (friends/contacts) for privacy ACLs, view/reaction analytics. — *3–4 weeks*

### (d) The platform layer — **~4–7 months, 2–3 engineers (after layer (c) exists)**

- **§23 Telegram bot integration** (distinct from M1 Telegram login): stand up a Telegram bot service + webhook + account linking to enable **upload-from-Telegram, send-to-Telegram, generate-share-link-via-Telegram**, and bot commands (**bot login, upload-management, download-management, storage-info**). All 8 §23 features are unbuilt. Depends on (c) messaging only loosely — the bot/webhook surface can be built against existing storage APIs. — *3–4 weeks*
- **Bot platform** (M12): `bots` table, bot identity/tokens, bot CRUD API, **bot runtime/sandbox**, event handlers (auto-reply/auto-post wired to messaging), bot-scoped file/transfer API, per-bot dashboard. Depends on (c) messaging. — *8–10 weeks*
- **Mini-app platform + store** (M13): `mini_apps` table, embedded web-view host + **sandboxed runtime/SDK**, OAuth authorization-server for mini-app login, payment SDK (depends on real billing from (b)), store catalog + install/registry + store UI. — *10–12 weeks*
- **Revenue/marketplace** (M26): additional-storage SKUs, ad network + placement, sponsored channels/posts, mini-app + bot marketplaces with revenue-share. — *4–6 weeks*
- **Heavy AI** (M27 / §26): OCR pipeline (text-in-images/PDF → searchable index — Byte AI currently returns "coming soon"), face recognition + people index, **perceptual-hash similar-image detection** (a distinct deliverable — current dedup is **exact SHA256 only**, and exact-hash duplicate *detection* is already shipped per §26), **ML content categorization** (a distinct deliverable — current categorization is **extension-only**, not content-model-based), translation API, voice-to-text ASR, recommendation engine. — *each is its own multi-week integration; 8–12 weeks as a bucket*

---

## 5. What It Takes to Reach the Full Vision

Be blunt about the two halves, because they are not on the same timeline.

**The storage product is weeks of polish away from shippable.** The hard parts are already built and production-shaped: 60 REST endpoints, content-addressed dedup with refcount GC, video transcode (poster/teaser/720p stream), share links with passwords/expiry/analytics, referrals, quota/plans, FCM + durable inbox, soft-delete with a 30-day janitor, faceted search, and full session management with refresh-token rotation. Most of what's "missing" in Document A is **UI not wired to endpoints that already exist** (folder CRUD, copy, sort, multi-select, search facets) plus a short list of real-but-bounded backend work (resumable/tus upload, HLS rendition serving, Razorpay/IAP billing, a download manager). **Two caveats keep the headline honest:** the §24 web file-manager panel and the §25 desktop app are not "polish" — they are effectively unbuilt and were previously hidden in the roadmap; and the only shipped feature across §23–§26 is exact-hash duplicate detection (§26). With those folded in, a focused team could still reach a genuinely competitive TeraBox-class product — across mobile, an authenticated web dashboard, and basic admin — in **roughly 2–3 months**, provided the web panel and desktop sync are explicitly scoped in rather than assumed done.

**The Telegram + Discord + mini-app ecosystem is a different company.** It is a multi-quarter, multi-engineer build on **infrastructure that does not exist today**: there is no realtime messaging service (no WebSocket/SSE anywhere), no WebRTC SFU or signaling for voice/video, no bot runtime, no mini-app sandbox, no Telegram bot/webhook surface, and no `messages`/`chats`/`groups`/`channels`/`bots`/`mini_apps`/`stories` tables in the schema. Every "done" checkbox in Document B is really a Document-A storage feature wearing a Document-B label. Built sequentially and properly, the social layer alone is **5–8 months**, and the platform layer on top of it another **4–7 months** — realistically **a year-plus of 2–3 dedicated engineers**, before counting the heavy-AI line items (OCR, face recognition, perceptual-hash similar-image, ML categorization, translation, ASR), each of which is its own integration.

**Recommendation — take the focused-slice path, do not boil the ocean.** Ship the storage product first (it's almost done and it's the part that already works) — but scope the §24 web panel and §25 desktop sync into that first release explicitly, since they are currently unbuilt and easy to mistake for done. Then, if the social vision is still the goal, build **one thin vertical slice before anything else: 1:1 plus small-group text chat with file sharing**, on a single new realtime service (WebSocket gateway + `messages`/`chats` tables + receipts/presence). That one slice is the load-bearing foundation — saved messages, status, groups, channels, bots, and mini-apps all sit on top of it and are dead on arrival without it. Defer WebRTC (voice/video calls and live streaming) until text chat has real usage; it is the most expensive infrastructure in the entire spec and the easiest to bolt on later via a managed SFU (LiveKit/mediasoup) once the messaging spine exists. Treat §23 Telegram bot integration, stories, auto-post, the bot platform, the mini-app store, and heavy AI as explicitly post-v1 — they are product bets, not MVP requirements, and sizing them into the first release would sink the storage product that is currently within reach of done.