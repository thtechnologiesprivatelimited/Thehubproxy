I now have everything I need: the full stack, conventions, the existing blob/share/upload/notify pipeline, JWT auth, sqlc style, Flutter shell/Dio/push, and the gap report's own recommendation confirming this exact MVP slice. I have enough to write the build-ready plan.

# ByteBox Chat MVP — Technical Plan

**Scope:** 1:1 and small-group (≤ 50 members) **text** chat with **file sharing** via the existing blob pipeline. The load-bearing first slice of the deferred Telegram social layer (Document B).

**Explicitly out of scope:** voice/video/WebRTC, channels, bots, mini-apps, stories, saved-messages-as-a-surface, reactions/stickers/GIF, edit/forward/pin/scheduled. Message **delete** is in scope only as a soft-delete (tombstone), nothing richer.

**Grounding:** This plan reuses the verified ByteBox stack — Go 1.26 + chi/v5 + pgx/v5 + sqlc (`pgx/v5`, TEXT+CHECK not enums) + goose migrations + asynq on Valkey (`redis/go-redis/v9`) + HS256 JWT (`golang-jwt/v5`), on the `github.com/netsphereofficial-jpg/bytebox-api` module; Flutter + Riverpod v3 + Dio + `flutter_secure_storage` + `firebase_messaging`. The existing `commitFile`/blob-refcount/`notify()`/`device_tokens` paths are reused wholesale.

---

## 1. Realtime transport decision

### Decision: WebSocket gateway inside the existing Go API, fanned out across instances via Valkey pub/sub.

A new `internal/ws` package adds a single authed endpoint `GET /v1/ws` to the **existing** `cmd/api` binary (not a separate service). On `netsphere-prod` the API already holds a live `redis.Client` to Valkey (`rdb` in `cmd/api/main.go`, line 48) and an `asynq.Client`; we reuse that same Valkey for pub/sub. No new infrastructure box.

**Library: `github.com/coder/websocket`** (the maintained successor to `nhooyr.io/websocket`).

- Idiomatic `context.Context` API — matches the codebase's ctx-threaded handlers and pgx calls.
- `wsjson.Read`/`wsjson.Write` helpers map cleanly to our JSON envelope.
- First-class `net/http` `http.Handler` integration — drops straight into the chi router behind `d.JWT.Authed`-style middleware.
- Single allocation per masked frame; fine for our scale (thousands, not millions, of concurrent sockets).

`gorilla/websocket` is the conventional alternative and would also work, but its callback/goroutine-per-conn read-loop model is more boilerplate and its ctx story is weaker. Either is acceptable; the plan standardizes on `coder/websocket` for the ctx ergonomics. **This is the only new third-party dependency.**

### Fan-out architecture (multi-instance correctness)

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

### Why not SSE (dismissed)

SSE is one-directional (server→client) over plain HTTP. It would force the client uplink (send message, typing-start, mark-read, ack) back onto separate REST calls, doubling round-trips and connection state for an inherently bidirectional surface. SSE also has no native ping/pong liveness, fights HTTP/1.1 per-host connection caps on mobile, and is awkward through Cloudflare's buffering. We'd be rebuilding half of WebSocket's framing for a worse result. The only thing SSE buys (proxy-friendliness) Cloudflare already grants WebSocket. **Rejected.**

> Cloudflare note: WebSocket is supported on CF proxied hostnames with no special config. The existing 100 MB proxied-body cap (already noted in `uploads_handlers.go`) is irrelevant to WS control frames; file attachments still flow over the existing REST upload path, not the socket.

---

## 2. Database schema

New migration **`migrations/0005_chat.sql`** (goose up/down, TEXT+CHECK convention, `timestamptz`, `gen_random_uuid()`, paise/enum style mirrored from `0001_core.sql`). sqlc parses migrations directly (`sqlc.yaml` `schema: "migrations"`), so this is the single source of truth.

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

## 3. REST + WS API surface

All endpoints live under `/v1`, behind the existing `d.JWT.Authed` group in `router.go`. Handlers go in a new **`internal/httpapi/chat_handlers.go`** on the existing `Deps` struct (thin handlers, domain logic in the store — matches the package doc comment).

### REST (CRUD + history; the durable path)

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

### WebSocket (live path)

`GET /v1/ws` — one socket per app session, multiplexing all the user's conversations. JSON envelope both directions:

```json
{ "type": "message|typing|presence|read|delivered|message_deleted|ack|error",
  "conversation_id": "…", "data": { … }, "client_nonce": "…" }
```

- **Server → client:** `message` (new message fan-out), `read`/`delivered` (receipts), `typing` (other user typing), `presence` (online/offline), `message_deleted`, `ack` (echo of the client's own optimistic send with the canonical `id`+`seq` so the optimistic bubble reconciles).
- **Client → server (uplink, ephemeral only):** `typing` (start/stop, no DB write — published straight to Valkey with a short TTL), and lightweight `ping`. **Durable actions (send message, mark read) go over REST**, not the socket, so persistence and the WS fan-out stay decoupled and a dropped socket never loses a message. The socket is for *delivery and presence*, the REST API is for *truth*.

This split (durable writes over REST, live delivery + ephemeral signals over WS) keeps the gateway stateless-ish and makes reconnect trivial: on reconnect the client just re-fetches the latest page per visible conversation and resubscribes.

---

## 4. Flutter app

New feature module **`lib/features/chat/`**, following the existing `features/<name>/` + Riverpod-provider convention (mirrors `files/files_providers.dart`).

### Navigation
Add a **Chats** tab to the bottom nav in `lib/app/app_shell.dart`. The current `_CloudNav` is a fixed 5-slot bar (Home / Files / Byte AI center / Share / Me). Cleanest fit: replace the **Share** label slot with **Chats** (`Icons.chat_bubble_rounded`) and move "Share" into the Files/overflow surface, OR widen to a 6th slot. Add `ChatsScreen()` to the `_tabs` `IndexedStack` list. Recommend swapping the Share tab → Chats and relocating share entry, to keep the bar uncluttered.

### Screens / widgets
- **`chat_list_screen.dart`** — conversation list. `FutureProvider`/`AsyncNotifier` calling `GET /v1/conversations`; rows show avatar, title (other member for direct), last-message preview, relative time, and an unread badge (`unread_count`). New-chat FAB → user picker (a thin `GET /v1/users/search`-style lookup; for MVP, start a DM by user id/handle).
- **`chat_thread_screen.dart`** — message thread. Reversed `ListView` (newest at bottom), keyset pagination on scroll-up (`before=<oldest seq>`), input bar with attach button.
- **`chat_controller.dart`** (Riverpod `Notifier`) — owns thread state, optimistic send, and reconciliation.

### Optimistic send + reconcile
On send: append a local message with a generated `client_nonce` and `status: sending`, fire `POST .../messages`. On REST 200 (or the WS `ack` with matching `client_nonce`, whichever arrives first), replace the optimistic bubble with the canonical message (`id`+`seq`), set `status: sent`. On error, mark `status: failed` with a retry affordance. The `(sender, client_nonce)` unique index guarantees a retried/duplicated send collapses to one row.

### WebSocket client + reconnect/backoff
New **`lib/core/chat_socket.dart`** using the `web_socket_channel` package (add to `pubspec.yaml`). It:
- Connects to `Env.apiBaseUrl` (`ws(s)://…/v1/ws`) with the JWT (see §5).
- Reuses the existing token-refresh discipline: on a `401`-style close it calls the same refresh used by `ApiClient` (`flutter_secure_storage` keys `bytebox.access`/`bytebox.refresh`) and reconnects with a fresh token.
- **Reconnect with exponential backoff + jitter** (e.g. 0.5s → 1 → 2 → 4 → max 30s), reset on a clean message. App-lifecycle aware: drop the socket on background, reconnect on resume.
- On every (re)connect: emit a `chatResyncProvider` tick so visible threads re-fetch their latest page (catches messages missed while disconnected — the durable store backfills, the socket only needs to deliver *future* messages).

### File attach
Reuses the existing upload path verbatim: the attach button opens the same `file_picker`/`image_picker` flow already used by `upload_sheet.dart`, calls the existing `ApiClient.uploadFile(...)` (`/v1/uploads/direct`) or the probe path, then sends the message with the returned file id in `attachment_file_ids`. Attachment rendering reuses `cached_network_image` + the existing `fileContentUrl`/`filePosterUrl` helpers and the existing in-app players (`video_player_screen.dart`, `audio_player_screen.dart`).

### Push for offline delivery
Reuses `services/push_service.dart` + the server `notify()` path (`notifications_handlers.go`) wholesale (see §7). Tapping a chat push deep-links into the thread via the existing FCM message listener; add a `kind: "chat"` branch that routes to `chat_thread_screen`.

---

## 5. Auth on the WebSocket

JWT in the **connect handshake**, validated by the existing `auth.Manager`.

Browsers can't set `Authorization` on a `WebSocket` open, and we want one consistent path with the mobile client, so:

- **Primary (mobile/Dio-adjacent):** pass the access token as a query param on the upgrade request — `GET /v1/ws?access_token=<jwt>`. The WS handler reads it, calls `d.JWT.Parse(tok)`, checks `claims.TokenType == "access"` (identical to `auth/middleware.go` `Authed`), extracts `UserID()`, and only then upgrades. A bad/expired token → `401` before upgrade, never an open socket.
- The token is short-lived (24h access JWT, per `NewManager(... 24*time.Hour ...)` in `cmd/api/main.go`); on expiry the socket closes and the Flutter client refreshes + reconnects (§4). Query-param tokens are acceptable here because the connection is `wss://` (TLS-terminated at Cloudflare) and access tokens are short-lived and rotatable; we deliberately do **not** put the long-lived refresh token on the socket.
- A new `internal/ws` `Authed`-style guard wraps the upgrade so the auth logic stays shared with the REST middleware (extract the bearer/param parse into a small helper both call).

Every subsequent server→client fan-out is authorized by membership: an envelope is only written to sockets whose `userID ∈ conversation_members(conversation_id)` (checked against the per-conversation member cache), so a hijacked subscription can't read foreign conversations.

---

## 6. Scaling notes

- **Valkey pub/sub fan-out.** One channel per conversation (`chat:conv:<id>`). Each instance subscribes only to channels it has interested local sockets for, and unsubscribes when the last local socket for a conversation drops — bounding subscription count to *active* conversations on that box, not all conversations. Pub/sub is fire-and-forget (at-most-once); that's fine because **the DB is the source of truth** and reconnect-resync backfills anything missed. No message is ever *only* in Valkey.
- **Message store pagination.** Keyset on `(conversation_id, seq DESC)` with the `idx_messages_conv_seq` index — O(log n + page) regardless of conversation depth, no `OFFSET` scans. Default page 50, hard cap 100.
- **Presence TTL.** Presence is a Valkey key per online user: `SET presence:<uid> <instance_id> EX 30`, refreshed by the socket's ping loop (~every 15s). Absence of the key ⇒ offline; no presence rows in Postgres, nothing to clean up. Presence change events are published on the user's conversation channels best-effort.
- **Typing TTL.** Typing is a published ephemeral event plus an optional `typing:<conv>:<uid>` Valkey key with a ~5s TTL so a late joiner can render current typers; never touches Postgres.
- **Connection limits.** `coder/websocket` read/write deadlines + ping/pong liveness reap dead sockets; cap concurrent sockets per user (e.g. 5) in the Hub to bound memory. The single-binary model means WS load scales with the same horizontal API autoscaling already in place on netsphere-prod; Valkey is the only shared coordination point and pub/sub there is cheap.
- **Hot-path member cache.** Per-conversation member sets cached in-process with a short TTL (e.g. 30s) + explicit bust on member add/remove, so fan-out dispatch doesn't hit Postgres per delivered message.
- **`last_message_at` denormalization** on `conversations` keeps the conversation-list sort index-only, avoiding a `messages` aggregate on every list load.

---

## 7. Push (offline delivery) — reuse existing FCM path

No new push infrastructure. On `SendMessage`, after publish, the handler determines recipients who are **not** currently connected (no `presence:<uid>` key in Valkey) and calls the existing `d.notify(ctx, recipientID, "chat", senderName, preview, "/chat/"+conversationID)`. `notify()` already (a) writes a durable `notifications` inbox row and (b) best-effort fans out to the user's `device_tokens` via `push.Sender.SendToAll` on a detached goroutine (`notifications_handlers.go`). The Flutter side already registers FCM tokens (`push_service.dart` → `POST /v1/devices`); we only add a `kind:"chat"` deep-link branch in the client's FCM handler. (Note: `push_service.dart` currently early-returns on iOS pending APNs — chat push is Android-first until APNs lands, exactly like the rest of the app today.)

> Optimization: skip the push entirely when the recipient has a live presence key (they got it over the socket). Skip the inbox write or coalesce per-conversation if chat notifications prove noisy — out of scope for v1.

---

## 8. Phased delivery checklist

| Phase | Deliverable | Effort |
|---|---|---|
| **0. Scaffolding** | Add `coder/websocket` to `go.mod`; `internal/ws` package skeleton; `web_socket_channel` to `pubspec.yaml`. | 0.5 day |
| **1. Schema + migration** | `migrations/0005_chat.sql`; `internal/store/queries/chat.sql`; `make sqlc`; verify generated `gen` compiles. The `seq` MAX+1-in-tx `SendMessage` and keyset `ListMessagesPage` are the load-bearing queries. | 2–3 days |
| **2. WS gateway** | `GET /v1/ws` upgrade + JWT-in-handshake auth guard; in-process `Hub`; Valkey pub/sub pump (subscribe/dispatch); presence + typing keys/TTL; ping/pong liveness; envelope codec. | 4–5 days |
| **3. REST endpoints** | `chat_handlers.go`: create/list/get conversation, send (persist→publish→push), list-messages cursor, read receipts, attach via existing files, soft-delete; `CanAccessFileViaConversation` fallback in `handleFileContent`; wire routes into `router.go`. | 4–5 days |
| **4. App — conversation list** | `lib/features/chat/`: Chats tab in `app_shell.dart`; `ApiClient` chat methods; `chat_list_screen.dart` with unread badges; new-chat/start-DM flow. | 3–4 days |
| **5. App — thread** | `chat_thread_screen.dart` + `chat_controller.dart`: reversed list, keyset pagination, optimistic send + reconcile; `chat_socket.dart` with reconnect/backoff + lifecycle + token-refresh; resync-on-reconnect. | 5–6 days |
| **6. Receipts + typing + presence** | `read` cursor UI (sent/delivered/seen ticks); typing indicators over WS; online/last-seen presence dots; file attach end-to-end via existing upload + attachment rendering. | 3–4 days |
| **7. Push** | `kind:"chat"` branch in server `notify` call + offline-only gating via presence; client FCM deep-link to thread; iOS-gated like existing push. | 1–2 days |

**Total: ~5–6 weeks for one engineer** for the 1:1 + small-group text-with-files core — consistent with the gap report's own "6–8 weeks for a solid 1:1 + group text core" sizing for the realtime messaging spine, trimmed because this MVP deliberately defers presence-richness, reactions, edit, and everything in the out-of-scope list.

**Critical risks to watch:** (1) `seq` assignment contention under concurrent group sends — validate the tx-retry path under load early; (2) WS auth-token expiry mid-session — the reconnect+refresh loop must be airtight or threads silently stop updating; (3) attachment authorization — the `CanAccessFileViaConversation` fallback must not accidentally widen access to non-attachment files.

### Critical Files for Implementation
- /Users/itsnikhilsahu/Development/bytebox-api/internal/httpapi/router.go
- /Users/itsnikhilsahu/Development/bytebox-api/internal/httpapi/uploads_handlers.go
- /Users/itsnikhilsahu/Development/bytebox-api/internal/httpapi/notifications_handlers.go
- /Users/itsnikhilsahu/Development/bytebox-api/migrations/0001_core.sql
- /Users/itsnikhilsahu/Development/bytebox-app/lib/core/api_client.dart