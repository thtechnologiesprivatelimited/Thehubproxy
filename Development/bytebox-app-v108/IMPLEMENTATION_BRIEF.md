# ByteBox — Implementation Brief & Status

**Date:** 2026-06-16 · **Repos:** `bytebox-api` (Go), `bytebox-app` (Flutter), `bytebox-web`
**Bottom line:** Two work streams are **done and validated in place but NOT deployed**: the home-tab redesign (app) and three backend quick-wins (api). Three forward plans (chat MVP, HLS streaming, app quick-wins) are **specs only — no code written**. MSG91 phone login is specced and waiting on keys.

---

## 1. What was implemented in place

### A. App — Home tab redesign — DONE, analyze clean
**Files changed**
- `/Users/itsnikhilsahu/Development/bytebox-app/lib/features/home/home_screen.dart`
- `/Users/itsnikhilsahu/Development/bytebox-app/lib/features/home/home_widgets.dart` (new)

**What changed:** Rebuilt the home tab as a dense TeraBox-style dashboard on the app's own Cloud Light theme and existing tokens/widgets (tighter 10–14px paddings, caption/title type). Top to bottom: compact top bar (wordmark + search + notifications bell with live unread badge) → profile row (avatar with gradient-initial fallback, name, plan chip) → slim premium banner (hidden when premium) → twin mini cards (Invite & Earn / Byte AI) → My Storage card (used/total, thin progress bar that turns amber >90%, "Get free space") → 2×4 quick-action grid → promo strip (hidden when premium) → Recent files (up to 6 `FileRow`s, falls back to `rootListingProvider` so it is rarely empty). Returns a `RefreshIndicator > CustomScrollView` (no Scaffold/AppBar), so the shell FAB and bottom nav are untouched. **Fixes an existing bug** where Recycle Bin routed to `SearchScreen` (now → `TrashScreen`). All reusable pieces live in `home_widgets.dart`; copy avoids em-dashes/AI-tell.

**Validation:** `flutter analyze` → "4 issues found" = exactly the 4 pre-existing info-level `use_null_aware_elements` lints in `lib/core/api_client.dart` (lines 172, 211, 370, 371), acceptable to leave. **Zero errors/warnings in the two touched files.**

**Followups (non-blocking):**
- "Upload" quick-action and shell FAB both open the same `showUploadSheet` (intentional, slightly redundant — could drop one).
- Profile-row tap is a deliberate no-op (spec-allowed). To make it jump to the Me tab, `app_shell` must expose tab switching (e.g. a `tabIndexProvider`) since the index is currently private `setState` in `_HomeShellState`. Same constraint is why Byte AI is reached via `MaterialPageRoute` rather than a tab-switch API.

### B. Backend — three quick-wins — DONE, build/vet/sqlc green
**Files changed**
- `/Users/itsnikhilsahu/Development/bytebox-api/migrations/0005_app_kind.sql` (new)
- `/Users/itsnikhilsahu/Development/bytebox-api/internal/httpapi/uploads_handlers.go`
- `/Users/itsnikhilsahu/Development/bytebox-api/internal/store/queries/shares.sql`
- `/Users/itsnikhilsahu/Development/bytebox-api/internal/httpapi/shares_handlers.go`
- `/Users/itsnikhilsahu/Development/bytebox-api/internal/httpapi/account_handlers.go`
- `/Users/itsnikhilsahu/Development/bytebox-api/internal/httpapi/router.go`
- `/Users/itsnikhilsahu/Development/bytebox-api/internal/store/gen/shares.sql.go` (regenerated)

**Task 1 — `'app'` file kind:** migration `0005_app_kind.sql` drops the inline `files_kind_check` and re-adds it allowing `'app'` (uses `DROP CONSTRAINT IF EXISTS`; down migration reclassifies `'app'` rows → `'other'` before narrowing). `detectKind()` now maps `.apk .exe .ipa .dmg .msi .deb .appimage` → `'app'`. Only new uploads classify as `'app'`; existing rows untouched.

**Task 2 — public folder-share enumeration:** new sqlc queries in `queries/shares.sql` (`GetShareMeta` resolves a share by token **without** joining files, so folder-only shares with `file_id NULL` now resolve; plus `GetFolderByID`, `ListSharedSubfolders`, `ListSharedFolderFiles`, all owner-agnostic — the token is the authz). `handleViewShare` now branches: `folder_id` set → response carries a `folder` object `{id, name, subfolders[], files[]}`; `file_id` set → unchanged `file` object + preview/poster. `GetShareView` is retained for `handleSaveShare` and the media handler, so existing file-share behavior is fully preserved.

**Task 3 — avatar removal:** new `POST /v1/me/avatar/remove` (authed) → `handleRemoveAvatar` nulls `avatar_blob` + `avatar_url` via the existing `SetUserAvatarBlob` (nil pointers), releases the prior blob through the existing `releaseBlob` GC helper, returns the updated user. Idempotent. Route registered next to `POST /me/avatar`.

> **Client contract note for the engineer:** the **app quick-wins spec (Appendix C, §3a)** assumes the route is `DELETE /v1/me/avatar`. The backend actually shipped `POST /v1/me/avatar/remove`. **Reconcile these** — either point `ApiClient.removeAvatar()` at `POST /v1/me/avatar/remove`, or add a `DELETE /v1/me/avatar` alias on the server. (Recommend pointing the client at the shipped POST route.)

**Validation:** `sqlc generate` → exit 0; `go build ./...` → exit 0; `go vet ./...` → exit 0 (combined run printed `ALL_PASS`). Pre-existing gofmt field-alignment nit in the `Deps` struct in `router.go` predates these edits and was left alone (out of scope; does not affect build/vet).

**Followups:** optional client work to render the new share `folder` object (web + app) and an app UI button hitting the avatar-remove route.

---

## 2. Remaining steps for the main engineer

**Deploy (backend quick-wins) — nothing is on the box yet:**
1. **Run migration `0005_app_kind.sql` via goose** against the target DB **before** the new binary serves traffic — otherwise an `'app'`-kind insert violates the old CHECK.
2. **Deploy the rebuilt API binary** carrying the new handlers/routes: folder-share enumeration on `GET /v1/shares/{token}` and `POST /v1/me/avatar/remove`.
3. *(Optional, separate)* update **web + app** to render the new public-share `folder` object.

**Verify (home redesign):**
4. Run the app on the iOS/Android simulator and **eyeball the new home tab** — density, the amber >90% storage state, premium-hidden banners for premium users, badge counts, and that Recycle Bin now opens Trash (not Search). Analyze is already clean; this is a visual pass only.

**Implement (app quick-wins — spec in Appendix C, no code yet):**
5. Land **`FileKind.app`** first (Appendix C §1) — it is a prerequisite: four exhaustive `switch`es over `FileKind` will fail to compile until patched (`file_actions.dart` `_kindIcon`, `trash_screen.dart` `_icon`, `byte_ai_engine.dart` `_labelFor`/`_iconFor`). Then the Apps category/filter chip, **Files sort** (replace the "coming soon" stub), and **avatar remove** wiring. Land these together (they touch the same `_sectionHeader`/`_content`). **When wiring avatar remove, use the shipped `POST /v1/me/avatar/remove` route, not the `DELETE` in the spec.**

**Decide + implement (backend feature):**
6. Two specced options, both build-ready:
   - **HLS multi-quality streaming (Appendix B)** — recommended; finishes a ~70%-built pipeline (ffmpeg, `video_renditions`, transcode worker, `/stream` integration point all already exist). Zero new accounts/keys. ~self-contained.
   - **Chat MVP (Appendix A)** — larger (~5–6 weeks, one new Go dep `coder/websocket` + one Flutter dep `web_socket_channel`), bigger surface.
   - *Recommendation:* ship **HLS** first (lower risk, high value, no new infra), schedule **Chat** as the next epic.

**Wire (MSG91 phone login — Appendix C §4, blocked on keys):**
7. When the MSG91 keys arrive: add `msg91_otp_widget` to `pubspec.yaml`, add `ApiClient.msg91Verify(...)`, wire the widget into `auth_screen.dart` (keep manual OTP as fallback), and implement server `POST /v1/auth/msg91/verify` (calls MSG91 `verifyAccessToken`, find-or-create by phone, return standard `AuthResult`). Client `--dart-define`s: `MSG91_WIDGET_ID`, `MSG91_TOKEN_AUTH`. Server env: `MSG91_AUTHKEY`, `MSG91_WIDGET_ID`.

---

## Appendix A — ByteBox Chat MVP (Technical Plan, verbatim)

**Scope:** 1:1 and small-group (≤ 50 members) **text** chat with **file sharing** via the existing blob pipeline. The load-bearing first slice of the deferred Telegram social layer (Document B).

**Explicitly out of scope:** voice/video/WebRTC, channels, bots, mini-apps, stories, saved-messages-as-a-surface, reactions/stickers/GIF, edit/forward/pin/scheduled. Message **delete** is in scope only as a soft-delete (tombstone), nothing richer.

**Grounding:** This plan reuses the verified ByteBox stack — Go 1.26 + chi/v5 + pgx/v5 + sqlc (`pgx/v5`, TEXT+CHECK not enums) + goose migrations + asynq on Valkey (`redis/go-redis/v9`) + HS256 JWT (`golang-jwt/v5`), on the `github.com/netsphereofficial-jpg/bytebox-api` module; Flutter + Riverpod v3 + Dio + `flutter_secure_storage` + `firebase_messaging`. The existing `commitFile`/blob-refcount/`notify()`/`device_tokens` paths are reused wholesale.

---

### 1. Realtime transport decision

#### Decision: WebSocket gateway inside the existing Go API, fanned out across instances via Valkey pub/sub.

A new `internal/ws` package adds a single authed endpoint `GET /v1/ws` to the **existing** `cmd/api` binary (not a separate service). On `netsphere-prod` the API already holds a live `redis.Client` to Valkey (`rdb` in `cmd/api/main.go`, line 48) and an `asynq.Client`; we reuse that same Valkey for pub/sub. No new infrastructure box.

**Library: `github.com/coder/websocket`** (the maintained successor to `nhooyr.io/websocket`).

- Idiomatic `context.Context` API — matches the codebase's ctx-threaded handlers and pgx calls.
- `wsjson.Read`/`wsjson.Write` helpers map cleanly to our JSON envelope.
- First-class `net/http` `http.Handler` integration — drops straight into the chi router behind `d.JWT.Authed`-style middleware.
- Single allocation per masked frame; fine for our scale (thousands, not millions, of concurrent sockets).

`gorilla/websocket` is the conventional alternative and would also work, but its callback/goroutine-per-conn read-loop model is more boilerplate and its ctx story is weaker. Either is acceptable; the plan standardizes on `coder/websocket` for the ctx ergonomics. **This is the only new third-party dependency.**

#### Fan-out architecture (multi-instance correctness)

The API runs behind Cloudflare and may scale to N instances. A socket for user A and a socket for user B can land on **different** instances. So in-process hub maps are not enough.

```
                       ┌─────────── instance 1 ───────────┐
client A  ──WS──►      │  Hub: map[userID][]*conn         │
                       │   on send → publish to Valkey    │
                       └──────────────┬───────────────────┘
                                      │ Valkey PUB/SUB
                       channel: chat:conv:<conversation_id>
                                      │
                       ┌──────────────┴─── instance 2 ────┐
client B  ──WS──►      │  SUBSCRIBE chat:conv:<id>         │
                       │   on message → write to local    │
                       │   sockets whose user ∈ members   │
                       └──────────────────────────────────┘
```

- **Write path:** `POST /v1/conversations/{id}/messages` persists the row (source of truth), then `PUBLISH chat:conv:<id> <json-envelope>`. The HTTP response returns the canonical message immediately; live delivery is the pub/sub side effect.
- **Each API instance** maintains an in-process `Hub`: `map[userID]map[*conn]struct{}` guarded by a `sync.RWMutex`. On WS connect it lazily `SUBSCRIBE`s to the Valkey channels for that user's active conversations (or one coarse subscription per conversation the user has a socket interested in; see §6 for the subscription model).
- A single goroutine per instance pumps the Valkey `PubSub` channel and dispatches each envelope to local sockets whose `userID` is a member of the target conversation (membership checked against an in-memory per-conversation member cache, TTL-refreshed from `conversation_members`).
- **Typing/presence/receipt** events that don't need durability are published to Valkey directly (no DB write), same channel, different envelope `type`.

#### Why not SSE (dismissed)

SSE is one-directional (server→client) over plain HTTP. It would force the client uplink (send message, typing-start, mark-read, ack) back onto separate REST calls, doubling round-trips and connection state for an inherently bidirectional surface. SSE also has no native ping/pong liveness, fights HTTP/1.1 per-host connection caps on mobile, and is awkward through Cloudflare's buffering. We'd be rebuilding half of WebSocket's framing for a worse result. The only thing SSE buys (proxy-friendliness) Cloudflare already grants WebSocket. **Rejected.**

> Cloudflare note: WebSocket is supported on CF proxied hostnames with no special config. The existing 100 MB proxied-body cap (already noted in `uploads_handlers.go`) is irrelevant to WS control frames; file attachments still flow over the existing REST upload path, not the socket.

---

### 2. Database schema

New migration **`migrations/0005_chat.sql`** (goose up/down, TEXT+CHECK convention, `timestamptz`, `gen_random_uuid()`, paise/enum style mirrored from `0001_core.sql`). sqlc parses migrations directly (`sqlc.yaml` `schema: "migrations"`), so this is the single source of truth.

> **Conflict note (added):** this migration is numbered `0005_chat.sql`, but the **already-shipped backend quick-win** uses `0005_app_kind.sql`, and the HLS spec (Appendix B) also proposes `0005_hls.sql`. **Renumber the unshipped migrations** (`0006_*`, `0007_*`) when picking up these plans — only `0005_app_kind.sql` is real today.

```sql
-- +goose Up
-- +goose StatementBegin

-- A conversation is a 1:1 DM or a small named group. type drives member-count
-- rules; 'direct' is capped at 2 members and deduped by member pair.
CREATE TABLE conversations (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    type         TEXT NOT NULL CHECK (type IN ('direct','group')),
    title        TEXT,                                  -- NULL for direct (derived client-side)
    created_by   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    -- denormalized for the conversation-list sort without a messages join:
    last_message_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_conversations_last_msg ON conversations(last_message_at DESC);

CREATE TABLE conversation_members (
    conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role            TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner','member')),
    -- per-member read cursor: the seq of the last message this user has read.
    last_read_seq   BIGINT NOT NULL DEFAULT 0,
    joined_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    left_at         TIMESTAMPTZ,                        -- soft leave; NULL = active
    PRIMARY KEY (conversation_id, user_id)
);
CREATE INDEX idx_conv_members_user ON conversation_members(user_id) WHERE left_at IS NULL;

-- For 'direct' conversations, enforce one-per-pair via a deterministic key
-- (min(uid)||max(uid)) computed in the application and stored here.
CREATE TABLE direct_keys (
    pair_key        TEXT PRIMARY KEY,                   -- 'uuidA:uuidB' sorted
    conversation_id UUID NOT NULL UNIQUE REFERENCES conversations(id) ON DELETE CASCADE
);

CREATE TABLE messages (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    sender_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    -- monotonic per-conversation ordering key. Drives the pagination cursor and
    -- the read cursor. Assigned in the same tx as the insert (see SendMessage).
    seq             BIGINT NOT NULL,
    body            TEXT NOT NULL DEFAULT '',           -- text; '' allowed when attachment-only
    client_nonce    TEXT,                               -- client-supplied idempotency key (optimistic send dedup)
    deleted_at      TIMESTAMPTZ,                        -- tombstone (soft delete)
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (conversation_id, seq)
);
-- Keyset pagination: newest-first within a conversation.
CREATE INDEX idx_messages_conv_seq ON messages(conversation_id, seq DESC);
-- Idempotent optimistic send: a (sender, nonce) is unique when present.
CREATE UNIQUE INDEX idx_messages_nonce ON messages(sender_id, client_nonce)
    WHERE client_nonce IS NOT NULL;

-- Attachments reference EXISTING files/blobs — zero new storage. We point at a
-- files row (so quota/refcount/dedup all flow through the existing pipeline).
CREATE TABLE message_attachments (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    message_id  UUID NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    file_id     UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_msg_attach_message ON message_attachments(message_id);

-- Per-user read receipts. We keep last_read_seq on the membership row as the
-- fast path (delivery/seen counts), and this table only if we later need
-- per-message granularity. For the MVP, last_read_seq on the membership IS the
-- receipt store — message_reads is created but written lazily / kept minimal.
CREATE TABLE message_reads (
    conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    last_read_seq   BIGINT NOT NULL DEFAULT 0,
    delivered_seq   BIGINT NOT NULL DEFAULT 0,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (conversation_id, user_id)
);

-- +goose StatementEnd
-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS message_reads;
DROP TABLE IF EXISTS message_attachments;
DROP TABLE IF EXISTS messages;
DROP TABLE IF EXISTS direct_keys;
DROP TABLE IF EXISTS conversation_members;
DROP TABLE IF EXISTS conversations;
-- +goose StatementEnd
```

**Ordering & cursor design.** Each message gets a per-conversation monotonic `seq` (a `BIGINT`, assigned as `COALESCE(MAX(seq),0)+1` for that conversation inside the `SendMessage` transaction — same `WithTx` helper already in `store.go`). `seq` (not `created_at`) is the cursor because it is gap-free, total-ordered, and immune to clock skew across instances. **Pagination cursor = the `seq` value**; "older page" = `WHERE conversation_id = $1 AND seq < $cursor ORDER BY seq DESC LIMIT $n`. The read cursor (`last_read_seq`) and unread counts are trivial integer comparisons against `seq`.

> Concurrency note: two simultaneous sends in one conversation racing on `MAX(seq)+1` are serialized by the `UNIQUE (conversation_id, seq)` constraint — on conflict the tx retries. For MVP group sizes (≤ 50) this is fine. (A `BIGSERIAL`-per-conversation would need dynamic sequences; the MAX+1-in-tx approach is simpler and matches the existing TEXT+CHECK, no-fancy-PG-features house style.)

**sqlc queries** go in a new **`internal/store/queries/chat.sql`** (mirroring `shares.sql` style with `-- name: X :one/:many/:exec` annotations). Key queries: `CreateConversation`, `AddMember`, `GetDirectByPairKey`, `ListConversationsForUser` (joins last message + unread count via `last_read_seq`), `SendMessage` (the MAX+1 insert), `ListMessagesPage` (keyset), `GetMessageWithAttachments`, `MarkRead` (UPSERT `message_reads` + `UPDATE conversation_members.last_read_seq`), `ListMembers`, `TombstoneMessage`. Run `make sqlc` (the existing generate target) to regenerate `internal/store/gen`.

---

### 3. REST + WS API surface

All endpoints live under `/v1`, behind the existing `d.JWT.Authed` group in `router.go`. Handlers go in a new **`internal/httpapi/chat_handlers.go`** on the existing `Deps` struct (thin handlers, domain logic in the store — matches the package doc comment).

#### REST (CRUD + history; the durable path)

| Method & path | Purpose |
|---|---|
| `POST /v1/conversations` | Create or fetch. Body `{type, member_ids[], title?}`. For `direct`, computes `pair_key`, returns existing if present (idempotent). For `group`, creator becomes `owner`. |
| `GET /v1/conversations` | List caller's conversations, newest-activity first, with `last_message`, `unread_count`, and other-member summary for `direct`. |
| `GET /v1/conversations/{id}` | Conversation detail + member list. |
| `GET /v1/conversations/{id}/messages?before=<seq>&limit=50` | Keyset page, newest-first. `before` omitted = latest page. Returns messages + inlined attachments (file id/name/kind/size + a `content_url`). |
| `POST /v1/conversations/{id}/messages` | Send. Body `{body, client_nonce, attachment_file_ids?[]}`. Persists (assigns `seq`), publishes to Valkey, returns canonical message. Idempotent on `(sender, client_nonce)`. |
| `POST /v1/conversations/{id}/read` | Body `{up_to_seq}`. Advances the caller's read cursor; publishes a `read` receipt event. |
| `DELETE /v1/conversations/{id}/messages/{mid}` | Soft-delete (tombstone) own message; publishes a `message_deleted` event. |
| `POST /v1/conversations/{id}/members` | (group, owner-only) add member. `DELETE .../members/{uid}` to remove/leave. |

**File attach reuses the existing pipeline unchanged.** The client first uploads the file via the **existing** `POST /v1/uploads/probe` (instant/dedup) or `POST /v1/uploads/direct` (`uploads_handlers.go`), getting back a `files` row id. It then sends a message with `attachment_file_ids: [<that id>]`. `message_attachments` just references the `files` row, so blob refcount, quota charging (`commitFile`/`AddUsedBytes`), dedup, and content streaming (`GET /v1/files/{id}/content`, with range support) all work with **zero new storage or download code**. The chat layer adds **no** new blob handling.

> Authorization on attachment content: `GET /v1/files/{id}/content` is currently scoped to `OwnerID = uid` (`GetFileParams`). For a recipient to open a sender's attachment we add **one** narrow query `CanAccessFileViaConversation(file_id, viewer_id)` (EXISTS join through `message_attachments → messages → conversation_members`) and have `handleFileContent` fall back to it when the owner check misses. This is the only change to existing storage handlers.

#### WebSocket (live path)

`GET /v1/ws` — one socket per app session, multiplexing all the user's conversations. JSON envelope both directions:

```json
{ "type": "message|typing|presence|read|delivered|message_deleted|ack|error",
  "conversation_id": "…", "data": { … }, "client_nonce": "…" }
```

- **Server → client:** `message` (new message fan-out), `read`/`delivered` (receipts), `typing` (other user typing), `presence` (online/offline), `message_deleted`, `ack` (echo of the client's own optimistic send with the canonical `id`+`seq` so the optimistic bubble reconciles).
- **Client → server (uplink, ephemeral only):** `typing` (start/stop, no DB write — published straight to Valkey with a short TTL), and lightweight `ping`. **Durable actions (send message, mark read) go over REST**, not the socket, so persistence and the WS fan-out stay decoupled and a dropped socket never loses a message. The socket is for *delivery and presence*, the REST API is for *truth*.

This split (durable writes over REST, live delivery + ephemeral signals over WS) keeps the gateway stateless-ish and makes reconnect trivial: on reconnect the client just re-fetches the latest page per visible conversation and resubscribes.

---

### 4. Flutter app

New feature module **`lib/features/chat/`**, following the existing `features/<name>/` + Riverpod-provider convention (mirrors `files/files_providers.dart`).

#### Navigation
Add a **Chats** tab to the bottom nav in `lib/app/app_shell.dart`. The current `_CloudNav` is a fixed 5-slot bar (Home / Files / Byte AI center / Share / Me). Cleanest fit: replace the **Share** label slot with **Chats** (`Icons.chat_bubble_rounded`) and move "Share" into the Files/overflow surface, OR widen to a 6th slot. Add `ChatsScreen()` to the `_tabs` `IndexedStack` list. Recommend swapping the Share tab → Chats and relocating share entry, to keep the bar uncluttered.

#### Screens / widgets
- **`chat_list_screen.dart`** — conversation list. `FutureProvider`/`AsyncNotifier` calling `GET /v1/conversations`; rows show avatar, title (other member for direct), last-message preview, relative time, and an unread badge (`unread_count`). New-chat FAB → user picker (a thin `GET /v1/users/search`-style lookup; for MVP, start a DM by user id/handle).
- **`chat_thread_screen.dart`** — message thread. Reversed `ListView` (newest at bottom), keyset pagination on scroll-up (`before=<oldest seq>`), input bar with attach button.
- **`chat_controller.dart`** (Riverpod `Notifier`) — owns thread state, optimistic send, and reconciliation.

#### Optimistic send + reconcile
On send: append a local message with a generated `client_nonce` and `status: sending`, fire `POST .../messages`. On REST 200 (or the WS `ack` with matching `client_nonce`, whichever arrives first), replace the optimistic bubble with the canonical message (`id`+`seq`), set `status: sent`. On error, mark `status: failed` with a retry affordance. The `(sender, client_nonce)` unique index guarantees a retried/duplicated send collapses to one row.

#### WebSocket client + reconnect/backoff
New **`lib/core/chat_socket.dart`** using the `web_socket_channel` package (add to `pubspec.yaml`). It:
- Connects to `Env.apiBaseUrl` (`ws(s)://…/v1/ws`) with the JWT (see §5).
- Reuses the existing token-refresh discipline: on a `401`-style close it calls the same refresh used by `ApiClient` (`flutter_secure_storage` keys `bytebox.access`/`bytebox.refresh`) and reconnects with a fresh token.
- **Reconnect with exponential backoff + jitter** (e.g. 0.5s → 1 → 2 → 4 → max 30s), reset on a clean message. App-lifecycle aware: drop the socket on background, reconnect on resume.
- On every (re)connect: emit a `chatResyncProvider` tick so visible threads re-fetch their latest page (catches messages missed while disconnected — the durable store backfills, the socket only needs to deliver *future* messages).

#### File attach
Reuses the existing upload path verbatim: the attach button opens the same `file_picker`/`image_picker` flow already used by `upload_sheet.dart`, calls the existing `ApiClient.uploadFile(...)` (`/v1/uploads/direct`) or the probe path, then sends the message with the returned file id in `attachment_file_ids`. Attachment rendering reuses `cached_network_image` + the existing `fileContentUrl`/`filePosterUrl` helpers and the existing in-app players (`video_player_screen.dart`, `audio_player_screen.dart`).

#### Push for offline delivery
Reuses `services/push_service.dart` + the server `notify()` path (`notifications_handlers.go`) wholesale (see §7). Tapping a chat push deep-links into the thread via the existing FCM message listener; add a `kind: "chat"` branch that routes to `chat_thread_screen`.

---

### 5. Auth on the WebSocket

JWT in the **connect handshake**, validated by the existing `auth.Manager`.

Browsers can't set `Authorization` on a `WebSocket` open, and we want one consistent path with the mobile client, so:

- **Primary (mobile/Dio-adjacent):** pass the access token as a query param on the upgrade request — `GET /v1/ws?access_token=<jwt>`. The WS handler reads it, calls `d.JWT.Parse(tok)`, checks `claims.TokenType == "access"` (identical to `auth/middleware.go` `Authed`), extracts `UserID()`, and only then upgrades. A bad/expired token → `401` before upgrade, never an open socket.
- The token is short-lived (24h access JWT, per `NewManager(... 24*time.Hour ...)` in `cmd/api/main.go`); on expiry the socket closes and the Flutter client refreshes + reconnects (§4). Query-param tokens are acceptable here because the connection is `wss://` (TLS-terminated at Cloudflare) and access tokens are short-lived and rotatable; we deliberately do **not** put the long-lived refresh token on the socket.
- A new `internal/ws` `Authed`-style guard wraps the upgrade so the auth logic stays shared with the REST middleware (extract the bearer/param parse into a small helper both call).

Every subsequent server→client fan-out is authorized by membership: an envelope is only written to sockets whose `userID ∈ conversation_members(conversation_id)` (checked against the per-conversation member cache), so a hijacked subscription can't read foreign conversations.

---

### 6. Scaling notes

- **Valkey pub/sub fan-out.** One channel per conversation (`chat:conv:<id>`). Each instance subscribes only to channels it has interested local sockets for, and unsubscribes when the last local socket for a conversation drops — bounding subscription count to *active* conversations on that box, not all conversations. Pub/sub is fire-and-forget (at-most-once); that's fine because **the DB is the source of truth** and reconnect-resync backfills anything missed. No message is ever *only* in Valkey.
- **Message store pagination.** Keyset on `(conversation_id, seq DESC)` with the `idx_messages_conv_seq` index — O(log n + page) regardless of conversation depth, no `OFFSET` scans. Default page 50, hard cap 100.
- **Presence TTL.** Presence is a Valkey key per online user: `SET presence:<uid> <instance_id> EX 30`, refreshed by the socket's ping loop (~every 15s). Absence of the key ⇒ offline; no presence rows in Postgres, nothing to clean up. Presence change events are published on the user's conversation channels best-effort.
- **Typing TTL.** Typing is a published ephemeral event plus an optional `typing:<conv>:<uid>` Valkey key with a ~5s TTL so a late joiner can render current typers; never touches Postgres.
- **Connection limits.** `coder/websocket` read/write deadlines + ping/pong liveness reap dead sockets; cap concurrent sockets per user (e.g. 5) in the Hub to bound memory. The single-binary model means WS load scales with the same horizontal API autoscaling already in place on netsphere-prod; Valkey is the only shared coordination point and pub/sub there is cheap.
- **Hot-path member cache.** Per-conversation member sets cached in-process with a short TTL (e.g. 30s) + explicit bust on member add/remove, so fan-out dispatch doesn't hit Postgres per delivered message.
- **`last_message_at` denormalization** on `conversations` keeps the conversation-list sort index-only, avoiding a `messages` aggregate on every list load.

---

### 7. Push (offline delivery) — reuse existing FCM path

No new push infrastructure. On `SendMessage`, after publish, the handler determines recipients who are **not** currently connected (no `presence:<uid>` key in Valkey) and calls the existing `d.notify(ctx, recipientID, "chat", senderName, preview, "/chat/"+conversationID)`. `notify()` already (a) writes a durable `notifications` inbox row and (b) best-effort fans out to the user's `device_tokens` via `push.Sender.SendToAll` on a detached goroutine (`notifications_handlers.go`). The Flutter side already registers FCM tokens (`push_service.dart` → `POST /v1/devices`); we only add a `kind:"chat"` deep-link branch in the client's FCM handler. (Note: `push_service.dart` currently early-returns on iOS pending APNs — chat push is Android-first until APNs lands, exactly like the rest of the app today.)

> Optimization: skip the push entirely when the recipient has a live presence key (they got it over the socket). Skip the inbox write or coalesce per-conversation if chat notifications prove noisy — out of scope for v1.

---

### 8. Phased delivery checklist

| Phase | Deliverable | Effort |
|---|---|---|
| **0. Scaffolding** | Add `coder/websocket` to `go.mod`; `internal/ws` package skeleton; `web_socket_channel` to `pubspec.yaml`. | 0.5 day |
| **1. Schema + migration** | `migrations/0005_chat.sql` *(renumber — 0005 is taken)*; `internal/store/queries/chat.sql`; `make sqlc`; verify generated `gen` compiles. The `seq` MAX+1-in-tx `SendMessage` and keyset `ListMessagesPage` are the load-bearing queries. | 2–3 days |
| **2. WS gateway** | `GET /v1/ws` upgrade + JWT-in-handshake auth guard; in-process `Hub`; Valkey pub/sub pump (subscribe/dispatch); presence + typing keys/TTL; ping/pong liveness; envelope codec. | 4–5 days |
| **3. REST endpoints** | `chat_handlers.go`: create/list/get conversation, send (persist→publish→push), list-messages cursor, read receipts, attach via existing files, soft-delete; `CanAccessFileViaConversation` fallback in `handleFileContent`; wire routes into `router.go`. | 4–5 days |
| **4. App — conversation list** | `lib/features/chat/`: Chats tab in `app_shell.dart`; `ApiClient` chat methods; `chat_list_screen.dart` with unread badges; new-chat/start-DM flow. | 3–4 days |
| **5. App — thread** | `chat_thread_screen.dart` + `chat_controller.dart`: reversed list, keyset pagination, optimistic send + reconcile; `chat_socket.dart` with reconnect/backoff + lifecycle + token-refresh; resync-on-reconnect. | 5–6 days |
| **6. Receipts + typing + presence** | `read` cursor UI (sent/delivered/seen ticks); typing indicators over WS; online/last-seen presence dots; file attach end-to-end via existing upload + attachment rendering. | 3–4 days |
| **7. Push** | `kind:"chat"` branch in server `notify` call + offline-only gating via presence; client FCM deep-link to thread; iOS-gated like existing push. | 1–2 days |

**Total: ~5–6 weeks for one engineer** for the 1:1 + small-group text-with-files core — consistent with the gap report's own "6–8 weeks for a solid 1:1 + group text core" sizing for the realtime messaging spine, trimmed because this MVP deliberately defers presence-richness, reactions, edit, and everything in the out-of-scope list.

**Critical risks to watch:** (1) `seq` assignment contention under concurrent group sends — validate the tx-retry path under load early; (2) WS auth-token expiry mid-session — the reconnect+refresh loop must be airtight or threads silently stop updating; (3) attachment authorization — the `CanAccessFileViaConversation` fallback must not accidentally widen access to non-attachment files.

#### Critical Files for Implementation
- /Users/itsnikhilsahu/Development/bytebox-api/internal/httpapi/router.go
- /Users/itsnikhilsahu/Development/bytebox-api/internal/httpapi/uploads_handlers.go
- /Users/itsnikhilsahu/Development/bytebox-api/internal/httpapi/notifications_handlers.go
- /Users/itsnikhilsahu/Development/bytebox-api/migrations/0001_core.sql
- /Users/itsnikhilsahu/Development/bytebox-app/lib/core/api_client.dart

---

## Appendix B — HLS Multi-Quality Streaming (Recommendation + Spec, verbatim)

**Recommendation: Build (b) HLS Multi-Quality Streaming.**

**Justification (3-4 lines):** HLS is the lower-risk, more self-contained, higher-value choice. The schema (`video_renditions` with `master/360p/720p/1080p` labels), the worker, the ffmpeg binary (already in the Dockerfile), the asynq transcode task, and the `/files/{id}/stream` + player integration points all already exist — this is finishing a 70%-built pipeline, not starting one. It needs zero new accounts/keys (ffmpeg is local; `video_player` plays HLS natively on iOS/Android). Resumable upload (tus) by contrast needs a new wire protocol, partial-write/range-append support that neither blobstore backend has, multipart-assembly on R2, and a from-scratch client uploader with persistence — strictly more surface and more risk for a feature the 256MB direct cap already mostly covers.

---

### Backend: `/Users/itsnikhilsahu/Development/bytebox-api`

#### 1. Migration — `migrations/0005_hls.sql` (new)

> **Conflict note (added):** `0005` is already taken by `0005_app_kind.sql` (shipped). **Renumber this** (e.g. `0006_hls.sql`) on implementation.

`video_renditions` already exists in `0001_core.sql`. Add only the two columns the worker/handlers need that aren't there yet:

```sql
-- +goose Up
-- +goose StatementBegin
-- Master HLS playlist pointer on the file (fast path for the player; avoids a
-- renditions join on every stream request). hls_status drives the picker's
-- "still processing" state vs. the legacy single-file stream fallback.
ALTER TABLE files
    ADD COLUMN hls_master_key TEXT,
    ADD COLUMN hls_status     TEXT NOT NULL DEFAULT 'none'
               CHECK (hls_status IN ('none','processing','ready','failed'));
-- +goose StatementEnd
-- +goose Down
-- +goose StatementBegin
ALTER TABLE files DROP COLUMN hls_master_key, DROP COLUMN hls_status;
-- +goose StatementEnd
```

(Keep `video_renditions` as the per-rung detail table; `files.hls_master_key` is the denormalized hot-path pointer.)

#### 2. sqlc queries — `internal/store/queries/video.sql` (new)

```sql
-- name: CreateRendition :one
INSERT INTO video_renditions
  (file_id, label, object_prefix, playlist_key, poster_key, duration_s, width, height, ready)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
ON CONFLICT (file_id, label) DO UPDATE SET
  object_prefix=$3, playlist_key=$4, poster_key=$5, duration_s=$6,
  width=$7, height=$8, ready=$9
RETURNING *;

-- name: ListReadyRenditions :many
SELECT * FROM video_renditions
WHERE file_id = $1 AND ready = TRUE AND label <> 'master'
ORDER BY height ASC;

-- name: GetRendition :one
SELECT * FROM video_renditions WHERE file_id = $1 AND label = $2 LIMIT 1;

-- name: SetHLSReady :exec
UPDATE files SET hls_master_key = $2, hls_status = 'ready', status = 'ready',
  updated_at = now() WHERE id = $1;

-- name: SetHLSStatus :exec
UPDATE files SET hls_status = $2, updated_at = now() WHERE id = $1;
```

Run `make sqlc` to regenerate `internal/store/gen/video.sql.go`. (Read-only note: I cannot run it; the implementer must.)

#### 3. Worker pipeline — `internal/video/video.go` (changed)

Replace the single 720p `stream.mp4` step with an HLS ladder. Keep poster + teaser as-is (the share wall depends on them). New flow inside `transcode()`:

1. `ffprobeDuration` + add a `ffprobeHeight(in)` helper (reuses the `exec.CommandContext` pattern) to pick the ladder — never upscale: only emit rungs whose height ≤ source height, always include at least 360p.
2. For each rung in `{360:800k, 720:2800k, 1080:5000k}` produce a fragmented-MP4 or TS HLS variant into `dir/<label>/`:
   ```
   ffmpeg -y -i in -vf scale=-2:<h> -c:v libx264 -preset veryfast -crf 23 \
     -maxrate <bw> -bufsize <2*bw> -c:a aac -b:a 128k \
     -hls_time 6 -hls_playlist_type vod \
     -hls_segment_filename dir/<label>/seg_%03d.ts dir/<label>/index.m3u8
   ```
3. Upload every `.ts` + `index.m3u8` under `object_prefix = media/<file_id>/hls/<label>/`, `playlist_key = media/<file_id>/hls/<label>/index.m3u8`. Reuse the existing `t.upload(path, key)` walking the rung dir.
4. Write a **master playlist** `media/<file_id>/hls/master.m3u8` listing each rung with `#EXT-X-STREAM-INF:BANDWIDTH=…,RESOLUTION=WxH` pointing at **relative** `360p/index.m3u8` etc. (relative URIs are critical so the proxied serve endpoint resolves children without rewriting).
5. Per rung: `CreateRendition(ready=true)`. Then `SetHLSReady(fileID, masterKey)`. The master rendition row (`label='master'`) records the master playlist key.
6. On any failure keep the existing graceful fallback: `SetHLSStatus(fileID,'failed')` and still `SetVideoAssets` so `/stream` falls back to the original. The pipeline stays idempotent via the `ON CONFLICT` upsert + `MaxRetry(2)`.

`cmd/worker/main.go` needs no change (same `video.TypeTranscode` handler). `commitFile` in `uploads_handlers.go` already enqueues the task and sets status `processing` — add one line there to also `SetHLSStatus(f.ID,'processing')` for videos.

#### 4. Serve handlers — `internal/httpapi/media_handlers.go` (changed) + router

The player fetches a master playlist, then each variant playlist, then `.ts` segments — all must be authed and proxied through the blobstore (private R2). Add three routes under the authed file group in `internal/httpapi/router.go` (register **before** the `/files/{id}` wildcard, consistent with existing ordering):

```go
r.Get("/files/{id}/hls/master.m3u8", d.handleHLSMaster)
r.Get("/files/{id}/hls/{label}/{seg}", d.handleHLSSegment) // index.m3u8 or seg_NNN.ts
r.Head("/files/{id}/hls/master.m3u8", d.handleHLSMaster)
```

Handlers (add to `media_handlers.go`, reusing `GetFile` ownership check + `serveObject`):

- `handleHLSMaster`: load file, ownership-check via `GetFile{ID,OwnerID}`; if `hls_status != 'ready'` return 404 (player falls back to `/stream`). Else `serveObject(*f.HlsMasterKey, "application/vnd.apple.mpegurl", ...)` with `Cache-Control: private, max-age=60`. The relative child URIs in the master resolve to `…/hls/{label}/index.m3u8` against the request path.
- `handleHLSSegment`: validate `{label}` against the enum allowlist (`360p|720p|1080p`) and `{seg}` against `^(index\.m3u8|seg_\d{3}\.ts)$` to prevent key traversal; build key `media/<id>/hls/<label>/<seg>`; `serveObject` with mime `application/vnd.apple.mpegurl` for `.m3u8` else `video/mp2t`. Ownership-check the file first.

`handleFileStream` stays as the legacy/fallback path (non-HLS clients, in-flight processing). `Deps` needs no new fields.

#### 5. Optional cleanup
Add `media/<file_id>/hls/` prefix deletion to the janitor/hard-delete path (`internal/httpapi/janitor.go`) so renditions are GC'd with the file — list-and-delete by prefix via a new `blobstore` `DeletePrefix` or iterate known labels.

---

### App: `/Users/itsnikhilsahu/Development/bytebox-app`

`video_player: ^2.11.1` already plays HLS natively (AVPlayer on iOS, ExoPlayer on Android) — no new dependency. The player already streams from `fileStreamUrl`; add an HLS URL + a quality picker.

#### 6. `lib/core/api_client.dart` (changed)
Add URL builders next to `fileStreamUrl`:
```dart
String hlsMasterUrl(String id) => '${Env.apiBaseUrl}/v1/files/$id/hls/master.m3u8';
String hlsVariantUrl(String id, String label) =>
    '${Env.apiBaseUrl}/v1/files/$id/hls/$label/index.m3u8';
```
`authHeaders()` already supplies the bearer header `video_player` forwards to every segment request.

#### 7. `lib/core/models.dart` (changed)
Add `hlsStatus` (and optionally a `qualities` list) to `FileItem.fromJson` so the player knows whether HLS is ready before attempting it. The `/files/{id}` and listing JSON must include `hls_status` (extend `fileJSON` in `internal/httpapi/util.go`).

#### 8. `lib/features/player/video_player_screen.dart` (changed)
- In `_init()`: if `widget.file.hlsStatus == 'ready'`, point `VideoPlayerController.networkUrl` at `api.hlsMasterUrl(id)` (adaptive — AVPlayer/ExoPlayer auto-switch rungs). Else fall back to the existing `fileStreamUrl`. Wrap in try/catch already present so a master 404 falls back gracefully.
- Add a **quality picker**: a new control in `_Controls` (next to the speed pill) opening a small sheet listing `Auto / 1080p / 720p / 360p`. "Auto" uses the master URL; a specific rung re-creates the controller against `hlsVariantUrl(id,label)`, preserving position via the existing resume-position logic (`saveResumePosition`/`readResumePosition` in `playback_store.dart`) so the swap is seamless. Track `String _quality = 'auto'` in state alongside `_speed`.

#### Chunk/segment protocol summary
- Segments: HLS VOD, `-hls_time 6`, MPEG-TS, `seg_%03d.ts` per rung.
- Layout in object storage: `media/<file_id>/hls/master.m3u8` + `media/<file_id>/hls/<label>/{index.m3u8,seg_000.ts,…}`.
- Master uses **relative** child URIs; the API proxies every request (auth + private R2) — clients never touch R2 directly.
- Path-safety: `{label}` enum-allowlisted, `{seg}` regex-validated server-side.

#### Critical Files for Implementation
- /Users/itsnikhilsahu/Development/bytebox-api/internal/video/video.go
- /Users/itsnikhilsahu/Development/bytebox-api/internal/httpapi/media_handlers.go
- /Users/itsnikhilsahu/Development/bytebox-api/internal/httpapi/router.go
- /Users/itsnikhilsahu/Development/bytebox-app/lib/features/player/video_player_screen.dart
- /Users/itsnikhilsahu/Development/bytebox-app/lib/core/api_client.dart

---

## Appendix C — ByteBox Flutter App Quick-Wins (Implementation Spec, verbatim)

All paths absolute. Flutter/Dart 3.11 with `flutter_riverpod` 3.x, `dio` 5.x. The server is the source of truth for `FileKind` — the app never computes `kind` on upload, so there is **no client-side `detectKind`** to extend. Adding a new enum value makes several *exhaustive* `switch` statements fail to compile; every one is enumerated below.

---

### 1. `FileKind.app` ("Apps" category)

#### 1a. Add the enum value + keep `_kindFrom` working
File: `/Users/itsnikhilsahu/Development/bytebox-app/lib/core/models.dart` (line 71)

Change the enum to:
```dart
enum FileKind { video, image, doc, audio, archive, app, other }
```
`_kindFrom` (line 73) needs **no change** — it already matches on `k.name == s`, so a server `"kind":"app"` resolves automatically, and unknown strings still fall back to `FileKind.other`. Place `app` **before** `other` so `other` stays the catch-all and any code iterating `FileKind.values` (e.g. byte_ai_engine line 112/218) still treats `other` last.

> Server contract: the bytebox-api must emit `"kind":"app"` for installers (`.apk`, `.aab`, `.ipa`, `.exe`, `.msi`, `.dmg`, `.deb`, `.appimage`). Until it does, those files arrive as `archive`/`other` and simply show under "Other" — no client crash. No API client change is needed for detection. **(Note: backend Task 1 shipped — `detectKind()` now emits `'app'` for `.apk .exe .ipa .dmg .msi .deb .appimage`; `.aab` is NOT in the shipped set, add it server-side if needed.)**

#### 1b. Installer icon — `iconForKind`
File: `/Users/itsnikhilsahu/Development/bytebox-app/lib/widgets/file_tiles.dart` (`iconForKind`, line 9)

Add a case **before** `FileKind.other`:
```dart
    case FileKind.app:
      return Icons.android_rounded;
```
Use `Icons.android_rounded` (installer/package connotation; `Icons.apps_rounded` is an acceptable alternative). This function feeds every file row, byte_ai, shared, and share screens, so this single addition covers all icon rendering except the standalone switches below.

#### 1c. Make the other exhaustive switches compile
A non-`default` `switch` over `FileKind` is a compile error once a value is added. Add an `app` case to **each** of:

- `/Users/itsnikhilsahu/Development/bytebox-app/lib/features/files/file_actions.dart` — `_kindIcon` (line 247):
  ```dart
      case FileKind.app:
        return Icons.android_rounded;
  ```
- `/Users/itsnikhilsahu/Development/bytebox-app/lib/features/trash/trash_screen.dart` — `_icon` (line 162):
  ```dart
      case FileKind.app:
        return Icons.android_rounded;
  ```
- `/Users/itsnikhilsahu/Development/bytebox-app/lib/features/byteai/byte_ai_engine.dart` — two arrow-`switch` expressions (lines 265 & 274):
  ```dart
        FileKind.app => 'Apps',          // in _labelFor
        FileKind.app => Icons.android_rounded,  // in _iconFor
  ```
  Also add a color for `app` in the `_kindColors` map (line 36 area), e.g. `FileKind.app: Color(0xFF16A34A),` so byte_ai tiles tint correctly.

#### 1d. Surface an "Apps" category + filter chip
File: `/Users/itsnikhilsahu/Development/bytebox-app/lib/features/files/files_screen.dart`

1. Add to the `_Filter` enum (line 30):
   ```dart
   enum _Filter { all, images, videos, docs, audio, apps, other }
   ```
2. `_Filter.label` (line 34): add `case _Filter.apps: return 'Apps';`
3. `_Filter.matches` (line 50): add `case _Filter.apps: return kind == FileKind.app;` — and update the `other` case so installers don't double-count: leave it as `kind == FileKind.archive || kind == FileKind.other` (app is no longer folded into Other).
4. `_categories` list (line 78): insert before the Other tile:
   ```dart
   _Category(_Filter.apps, 'Apps', Icons.android_rounded, Color(0xFF16A34A)),
   ```
   (Pick a distinct accent; Other already uses slate `0xFF64748B`.)
5. `_filterKind()` (line 503): add `case _Filter.apps: return FileKind.app;`

The filter-chip row (line 321) and category row (line 295) both iterate `_Filter.values` / `_categories`, so they pick up "Apps" automatically — no further wiring.

**Optional — Search screen chips:** `/Users/itsnikhilsahu/Development/bytebox-app/lib/features/search/search_screen.dart` builds kind chips that map to `ApiClient.searchFiles(kind: ...)` (line 308 in api_client.dart sends `kind` as a string). If a kind-chip list exists there, add an `'app'` entry; the API method already passes any string through, so **no ApiClient change** is required.

**Home screen (optional):** `/Users/itsnikhilsahu/Development/bytebox-app/lib/features/home/home_screen.dart` line 261 folds `other + archive`. Add an Apps row or include `_count(FileKind.app)` there for parity if desired. **(Note: home_screen.dart was rebuilt in this work stream — re-check the current line/structure before applying this optional change.)**

**New ApiClient method:** none.

---

### 2. Files SORT (replace the "Sorting coming soon" stub)

File: `/Users/itsnikhilsahu/Development/bytebox-app/lib/features/files/files_screen.dart`

`FileItem` already carries `name`, `sizeBytes`, and `createdAt` (ISO string, nullable); `Folder` carries `name` only. Sort is purely client-side over the already-loaded `Listing` — **no ApiClient method.**

#### 2a. Add a sort enum + state
Near `_Filter` (line 30) add:
```dart
enum _Sort { nameAsc, newest, largest }

extension on _Sort {
  String get label => switch (this) {
        _Sort.nameAsc => 'Name (A–Z)',
        _Sort.newest => 'Newest',
        _Sort.largest => 'Largest',
      };
  IconData get icon => switch (this) {
        _Sort.nameAsc => Icons.sort_by_alpha_rounded,
        _Sort.newest => Icons.schedule_rounded,
        _Sort.largest => Icons.data_usage_rounded,
      };
}
```
In `_FilesScreenState` (line 87) add: `_Sort _sort = _Sort.nameAsc;`

#### 2b. Apply the sort in `_content`
In `_content` (line 401), after building `folders` and `files`, sort both. Folders only have names, so they always sort by name; files honor the active sort:
```dart
int byNameFolder(Folder a, Folder b) =>
    a.name.toLowerCase().compareTo(b.name.toLowerCase());
final sortedFolders = [...folders]..sort(byNameFolder);

int cmp(FileItem a, FileItem b) {
  switch (_sort) {
    case _Sort.nameAsc:
      return a.name.toLowerCase().compareTo(b.name.toLowerCase());
    case _Sort.largest:
      return b.sizeBytes.compareTo(a.sizeBytes); // desc
    case _Sort.newest:
      final da = DateTime.tryParse(a.createdAt ?? '');
      final db = DateTime.tryParse(b.createdAt ?? '');
      if (da == null && db == null) return 0;
      if (da == null) return 1;   // nulls last
      if (db == null) return -1;
      return db.compareTo(da);    // newest first
  }
}
final sortedFiles = [...files]..sort(cmp);
```
Use `sortedFolders`/`sortedFiles` when building the rows (lines 412 & 424). Do **not** mutate `data.folders`/`data.files` in place — copy first (these come from the cached provider).

#### 2c. Replace the stub with a sort menu
In `_sectionHeader` (line 377–384) replace the Sort `_RoundIconButton` with a `PopupMenuButton<_Sort>` wrapped to look like the existing round button:
```dart
PopupMenuButton<_Sort>(
  tooltip: 'Sort',
  position: PopupMenuPosition.under,
  color: AppColors.surface,
  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.card)),
  onSelected: (s) => setState(() => _sort = s),
  itemBuilder: (_) => [
    for (final s in _Sort.values)
      PopupMenuItem(
        value: s,
        child: Row(children: [
          Icon(s.icon, size: 18,
              color: s == _sort ? AppColors.primary : AppColors.textSecondary),
          const SizedBox(width: 10),
          Text(s.label, style: AppText.body(
              color: s == _sort ? AppColors.primary : AppColors.textPrimary)),
        ]),
      ),
  ],
  child: /* the existing _RoundIconButton visuals, made non-tappable:
            extract a _roundIconContainer(Icons.swap_vert_rounded, small: true)
            so the PopupMenuButton handles the tap */,
)
```
Extract the decorated `Container` out of `_RoundIconButton.build` (line 639) into a small const-style helper (or pass `onTap: null` and let the popup own the gesture) so the chrome is reused without a nested `InkWell` swallowing the tap.

**New ApiClient method:** none.

---

### 3. Remove avatar

> **Route reconciliation (added):** this spec assumes `DELETE /v1/me/avatar`, but the backend **shipped `POST /v1/me/avatar/remove`**. Point `ApiClient.removeAvatar()` at the shipped POST route (recommended) or add a `DELETE` alias on the server. The 3a snippet below is written for `DELETE`; adjust the verb/path to match what is deployed.

#### 3a. New ApiClient method
File: `/Users/itsnikhilsahu/Development/bytebox-app/lib/core/api_client.dart` — add next to `uploadAvatar` (line 376):
```dart
Future<User> removeAvatar() async {
  final res = await _dio.delete('/v1/me/avatar');
  return User.fromJson(res.data as Map<String, dynamic>);
}
```
Server contract: `DELETE /v1/me/avatar` clears `avatar_url` and returns the updated user JSON (same shape `uploadAvatar`/`me` return). If the backend instead returns `204 No Content`, change the body to `await _dio.delete('/v1/me/avatar'); return me();`. **(Shipped route returns the updated user JSON via `POST /v1/me/avatar/remove`, so prefer: `final res = await _dio.post('/v1/me/avatar/remove'); return User.fromJson(res.data as Map<String, dynamic>);`)**

#### 3b. Wire "Remove photo" into the account screen
File: `/Users/itsnikhilsahu/Development/bytebox-app/lib/features/account/account_screen.dart`

The avatar tap currently calls `pickAvatar` directly (line 161, `GestureDetector.onTap`). Replace the single tap with an action sheet so both "Change photo" and "Remove photo" are reachable. In `build` (after `pickAvatar`, line 56) add:

```dart
Future<void> removeAvatar() async {
  final messenger = ScaffoldMessenger.of(context);
  try {
    await ref.read(apiClientProvider).removeAvatar();
    await ref.read(sessionProvider.notifier).refreshUser();
    messenger.showSnackBar(const SnackBar(content: Text('Photo removed')));
  } catch (_) {
    messenger.showSnackBar(const SnackBar(content: Text('Could not remove photo')));
  }
}

void avatarMenu() {
  final hasAvatar = user.avatarUrl != null && user.avatarUrl!.isNotEmpty;
  showModalBottomSheet<void>(
    context: context,
    backgroundColor: AppColors.surface,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadii.sheet))),
    builder: (sheetCtx) => SafeArea(
      child: Column(mainAxisSize: MainAxisSize.min, children: [
        ListTile(
          leading: const Icon(Icons.photo_library_outlined, color: AppColors.primary),
          title: Text('Change photo', style: AppText.body()),
          onTap: () { Navigator.pop(sheetCtx); pickAvatar(); },
        ),
        if (hasAvatar)
          ListTile(
            leading: const Icon(Icons.delete_outline_rounded, color: AppColors.danger),
            title: Text('Remove photo', style: AppText.body(color: AppColors.danger)),
            onTap: () { Navigator.pop(sheetCtx); removeAvatar(); },
          ),
      ]),
    ),
  );
}
```

Then change the header wiring (line 85) to pass `avatarMenu` as `onAvatar`, OR keep `onAvatar: pickAvatar` for tap and add a long-press:

- In `_ProfileHeader` (line 145), add a `final VoidCallback onAvatarMenu;` field and on the avatar `GestureDetector` (line 161) set `onLongPress: onAvatarMenu` alongside the existing `onTap: onAvatar`. The user's wording allows either; the long-press option preserves the current one-tap-to-change behavior. Recommended: tap = `avatarMenu` (discoverable), since a long-press on an avatar is not signposted.

`refreshUser` already updates `sessionProvider`, and `_ProfileHeader` reads `user.avatarUrl` (line 155) so the UI reverts to the initial automatically.

---

### 4. MSG91 OTP widget — enable phone login

Goal: replace the unimplemented server-SMS OTP path with MSG91's official Flutter OTP widget for sending/verifying, while keeping the existing manual 6-digit `_phoneForm` as a fallback. The widget returns a MSG91 **access token (JWT)** to the app; the app posts it to the server, which validates it with MSG91 and issues ByteBox tokens.

#### 4a. pubspec dependency
File: `/Users/itsnikhilsahu/Development/bytebox-app/pubspec.yaml` — under `dependencies` (after `share_plus`, line ~52):
```yaml
  msg91_otp_widget: ^0.0.3
```
This is MSG91's official `msg91_otp_widget` (a.k.a. "OTP Widget"). Pin the latest published version at implementation time; `^0.0.3` is the current published line. Run `flutter pub get` (do not commit `pubspec.lock` changes unless asked). No native config is required beyond standard internet permission, which the app already has.

#### 4b. ApiClient method for widget-token exchange
File: `/Users/itsnikhilsahu/Development/bytebox-app/lib/core/api_client.dart` — add beside the OTP methods (lines 120–124):
```dart
/// Exchanges an MSG91 widget access token (JWT) for ByteBox auth tokens.
Future<AuthResult> msg91Verify(String widgetToken, {String? phone}) =>
    _auth('/v1/auth/msg91/verify', {
      'access_token': widgetToken,
      if (phone != null) 'phone': phone,
    });
```
Keep the existing `otpRequest` / `otpVerify` (lines 120–124) untouched — those drive the manual fallback form.

#### 4c. Wire the widget into the auth screen
File: `/Users/itsnikhilsahu/Development/bytebox-app/lib/features/auth/auth_screen.dart`

1. Import at top (after line 14):
   ```dart
   import 'package:msg91_otp_widget/msg91_otp_widget.dart';
   ```
2. Add two compile-time configs near `_phoneAuthEnabled` (line 42). These come from the MSG91 dashboard → OTP Widget; the **user will supply the values**, injected via `--dart-define`:
   ```dart
   static const _msg91WidgetId = String.fromEnvironment('MSG91_WIDGET_ID');
   static const _msg91TokenAuth = String.fromEnvironment('MSG91_TOKEN_AUTH');
   ```
   (`tokenAuth` here is the widget's public client token, distinct from the server `MSG91_AUTHKEY`.)
3. Flip the gate (line 42). Make it data-driven so the Phone tab only appears once configured:
   ```dart
   bool get _phoneAuthEnabled =>
       _msg91WidgetId.isNotEmpty && _msg91TokenAuth.isNotEmpty;
   ```
4. In `_phoneForm` (line 381), change the primary "Send code" button (line 396) to launch the MSG91 widget instead of `_sendCode`, while leaving the manual `_codeSent`/`_verifyCode` branch intact as the fallback path:
   ```dart
   Future<void> _startMsg91() => _run(() async {
     final phone = _phone.text.trim();           // E.164, e.g. +9198...
     final result = await OTPWidget.sendOTP(/* per package API */);
     // The widget UI collects + verifies the OTP and returns an access token.
     final token = await OTPWidget.verifyOTP(/* code */);
     if (token == null || token.isEmpty) {
       throw Exception('Verification cancelled');
     }
     final auth = await ref.read(apiClientProvider).msg91Verify(token, phone: phone);
     _apply(auth);
   });
   ```
   > Exact widget call surface depends on the installed `msg91_otp_widget` version — initialize with `OTPWidget.initializeWidget(_msg91WidgetId, _msg91TokenAuth)` (typically in `initState` or before first send), then `sendOTP`/`verifyOTP`/`retryOTP` return the JWT in their response map. Confirm the method names against the package's README at the pinned version. The contract the rest of this spec relies on: **obtain a widget access-token string, hand it to `msg91Verify`.**
5. Add a fallback affordance under the widget button: a `TextButton('Use manual code instead')` that calls the existing `_sendCode` (line 95) → server `otpRequest`, dropping into the current `_codeSent` UI (lines 406–453). This keeps the manual OTP form fully working when the widget errors or is unconfigured.

#### 4d. Server-side env still required (user provides the key)
The server must implement `POST /v1/auth/msg91/verify`: accept `{access_token, phone}`, call MSG91's **Verify Access Token** API (`https://control.msg91.com/api/v5/widget/verifyAccessToken`) with the server `authkey`, and on success find-or-create the user by phone and return the standard `AuthResult` JSON (`access_token`, `refresh_token`, `user`). Required server env on the box:
- `MSG91_AUTHKEY` — server authkey (secret; the user will provide).
- `MSG91_WIDGET_ID` — same widget id used by the app (for server-side verify).
- (Optional) `MSG91_OTP_TEMPLATE_ID` / `MSG91_SENDER_ID` — only needed if the server also drives the legacy `otpRequest` SMS path; not required for the widget flow.

Client `--dart-define`s needed to flip the tab on: `MSG91_WIDGET_ID`, `MSG91_TOKEN_AUTH`.

**New ApiClient method:** `msg91Verify(String widgetToken, {String? phone})` (4b). Existing `otpRequest`/`otpVerify` retained as fallback.

---

### Cross-cutting note
Adding `FileKind.app` (item 1) is a prerequisite for a clean build of items 2–4 in the same branch: the four exhaustive switches in 1c must be patched or the project will not compile, and the files_screen changes in 1d and 2 touch the same `_sectionHeader`/`_content` methods, so land them together.

#### Critical Files for Implementation
- /Users/itsnikhilsahu/Development/bytebox-app/lib/core/models.dart
- /Users/itsnikhilsahu/Development/bytebox-app/lib/core/api_client.dart
- /Users/itsnikhilsahu/Development/bytebox-app/lib/features/files/files_screen.dart
- /Users/itsnikhilsahu/Development/bytebox-app/lib/features/account/account_screen.dart
- /Users/itsnikhilsahu/Development/bytebox-app/lib/features/auth/auth_screen.dart