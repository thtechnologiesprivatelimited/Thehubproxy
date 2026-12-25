# Architecture

How ByteBox is put together and why. Read this before changing anything
structural.

## The shape of it

One Go backend serves every client. There is no business logic in the app, the
website or the admin panel that is not also enforced server-side.

```
   Flutter app          Web funnel           Admin panel        Telegram bot
   (Play / iOS)      (byteboxapp.com)   (admin.byteboxapp)   (@terabytelinkbot)
        │                    │                   │                   │
        │  JWT               │  public           │  X-Internal-Token │  X-Bot-Token
        └────────────────────┴─────────┬─────────┴───────────────────┘
                                       ▼
                            Go API  (chi, :8080 → :8120)
                                       │
              ┌────────────────────────┼────────────────────────┐
              ▼                        ▼                        ▼
        Postgres 17               Valkey 9              Cloudflare R2
     (source of truth)      (queues, pub/sub,          (blobs, video
                             presence, cache)          renditions, HLS)
                                       │
                                       ▼
                            asynq worker (cmd/worker)
                        ffmpeg transcode · push campaigns
                        · TeraBox ingest · retention sweeps
```

Two binaries share the whole `internal/` tree: `cmd/api` (HTTP + WebSocket) and
`cmd/worker` (background jobs). Same config, same database, same Valkey. That
means a helper written for a handler is immediately usable from a job and there is
no duplicated model layer.

## Data access

Postgres is the only source of truth. Queries are written as SQL in
`api/internal/store/queries/` and compiled to typed Go by **sqlc** into
`internal/store/gen/`. Schema changes are **goose** migrations in
`api/migrations/`, numbered and append-only. sqlc reads the migrations directly,
so the schema and the generated code cannot drift.

Never edit generated code and never edit a migration that has already been
applied to production. Add a new numbered file.

One known limitation: sqlc 1.31 cannot parse `WITH RECURSIVE` self-references. The
folder subtree walks (delete, restore, cycle checks) are therefore done as
breadth-first traversals in Go rather than in SQL. That is deliberate, not an
oversight.

## Storage and deduplication

This is the core of the product economics, so it is worth understanding properly.

A `blobs` row is keyed by the SHA-256 of the content and carries a `refcount`. A
`files` row is a user-visible name, folder and owner pointing at a blob. When a
user uploads:

1. The client can call `/v1/uploads/probe` with the hash first. If the blob
   already exists, the upload is instant: a new `files` row, a refcount bump, no
   bytes transferred.
2. Otherwise `/v1/uploads/direct` streams the body to R2 while hashing it, then
   commits the file.

Copying a file, saving someone else's share, and receiving a marketplace purchase
are all the same operation: insert a `files` row, bump the refcount. Zero bytes
written.

Deletion is the reverse. Trashing sets `deleted_at`. A janitor
(`internal/httpapi/janitor.go`) purges rows older than 30 days daily, decrements
the refcount, and garbage-collects the R2 object when the last reference goes.

`users.used_bytes` tracks the **logical** total the user sees. `quota_bytes` is a
displayed ceiling, with `-1` meaning unlimited. Physical storage is always smaller
than the sum of logical usage across the user base, and that difference is the
business.

There is a regression test for the invariant that `used_bytes` returns to its
starting value after an upload → copy → trash → restore → purge cycle. Keep it
passing.

## Uploads: the size ceiling

Cloudflare's free plan caps a proxied request body at 100 MB. Anything larger has
to bypass the proxy or use a resumable protocol.

A related bug worth remembering: passing `-1` as the object size to the S3 client
made it buffer the entire file in memory, which OOM-killed the container and
returned 502 on roughly a quarter of uploads. `blobstore.Store.Put` now takes an
explicit size so the client streams. Do not drop that parameter.

There is also no global HTTP timeout middleware, on purpose. It used to be 30
seconds, which killed long uploads and would have cut video streams.

## Video pipeline

Uploading a video enqueues an asynq `video.TypeTranscode` job. The worker shells
out to ffmpeg and produces three artifacts into R2:

- a poster image (640px wide JPEG),
- a 6 second muted teaser MP4, used by the public share page,
- a 720p streaming MP4.

The file moves from `processing` to `ready` when they land. Serving is split by
audience: `/v1/files/{id}/stream` and `/poster` require auth, while
`/v1/shares/{token}/teaser` and `/poster` are public so the funnel page works for
a logged-out visitor.

## Real-time

A single WebSocket at `GET /v1/ws`, authenticated with the same JWT bearer token
as REST. `internal/realtime/hub.go` holds the connections for one instance and
uses Valkey pub/sub on `rt:user:<uid>` to fan out across instances, so a message
finds the recipient wherever they are connected.

Each connection runs a write pump with pings and a read pump. Inbound frames route
through `Hub.SetInboundHandler`, which is wired in `NewRouter` (not in
`cmd/api/main`, because the handler method is unexported). Typing indicators come
in this way and are re-published to the other conversation members after a
membership check.

Presence uses two Valkey keys per user: `rt:online:<uid>` with a 75 second sliding
TTL refreshed on the 30 second ping, and `rt:seen:<uid>` stamped when the last
connection for that user closes.

If the recipient has no live socket, the same code path falls through to FCM.
Chat messages use `pushToUser` (push only, no inbox row). Channel posts and
system events use `notify()` (inbox row plus push).

## Authentication

Access tokens are stateless 24 hour JWTs. Refresh tokens are opaque, stored
hashed, and rotated on every use. Sign-in methods are email and password, Google,
Apple on iOS, and phone OTP through the MSG91 hosted widget.

The MSG91 flow is worth flagging because it is unusual: the client SDK returns an
access token, the server posts it to MSG91's `verifyAccessToken` endpoint, and the
verified phone number comes back in the response `message` field rather than in
the JWT claims. The server's MSG91 auth key is IP-whitelisted to the production
box.

Admin endpoints are gated by an `X-Internal-Token` header, not by a user JWT. The
Telegram bot uses a separate `X-Bot-Token`.

### Identity and PII

There is a single chokepoint, `internal/httpapi/identity.go`, that decides what
name is shown for a user. This exists because a bug once caused the display name
to fall back to the user's phone number, leaking it to strangers for 63% of
accounts. Migration `0051` backfilled safe usernames. Route every display-name
decision through that chokepoint rather than reading the column directly.

## Money

Google Play Billing through RevenueCat, with webhooks landing on the API.
Marketplace purchases are settled in ByteCoin with a 70/30 split.

One thing that catches people: RevenueCat reports a **refund as a cancellation**.
Migration `0050` adds the refund cascade that reverses the entitlement and the
associated coin movements correctly.

## Failure isolation

The S3 bucket probe at boot is advisory. It used to be fatal, which meant an
object-storage outage crash-looped both binaries and took down login, chat and
notifications along with file access. A storage outage should degrade only the
file endpoints. A narrowly-scoped R2 token can legitimately refuse `HeadBucket`
anyway, so it was never a sound gate.

## Client architecture

**App** (`app/lib/`) is Flutter with Riverpod using the Notifier API, Dio for
HTTP, and secure storage for tokens. It is organised by feature, one directory per
surface, under `lib/features/`: files, chat, channels, stories, market, billing,
byteai, backup, download, referral, search, player, upload, notifications,
account, onboarding, consent.

Byte AI is an **on-device** engine (`lib/features/byteai/byte_ai_engine.dart`)
with no API key. It intent-matches over the user's own file list and storage
stats to answer questions like "what is using my space". Swapping in a real LLM
later is a drop-in change.

**Web** (`web/src/`) is deliberately not a file manager. It is the funnel:
`Landing`, `Share` (the teaser-then-gate page), `Store` (marketplace preview),
`Download`, and the referral landing pages. The deep-link contract lives in
`src/lib/platform.ts`.

**Admin** (`admin/src/`) is a small internal SPA over the `/v1/admin/*` endpoints:
users, per-user detail, analytics with Recharts, push composition and campaign
detail, and the force-update version gate.

## Deployment topology

Everything runs on one Hetzner box as a co-tenant under `/srv/bytebox/`, behind a
shared Caddy that terminates TLS, behind Cloudflare. The API binds only to
`127.0.0.1:8120`. Postgres and Valkey are containers on the same compose project
with no host ports. Media lives in R2 and is served from a custom domain so egress
is free.

See [`DEPLOYMENT.md`](DEPLOYMENT.md) for the runbook.
