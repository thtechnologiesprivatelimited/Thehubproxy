# bytebox-terabot

**@terabytelinkbot** — a Telegram bot that converts any TeraBox share link into a
ByteBox watch link (`bytebox.app/s/<token>`), rehosted into your own R2 storage
under one fixed account with content + source dedup.

Three deployables + a backend change:

| Component | Path | Stack | Status |
|---|---|---|---|
| Telegram bot | `bot/` | Node + grammY | ✅ built + tested (13 tests) |
| TeraBox resolver | `resolver/` | Cloudflare Worker | ✅ built + tested (4 tests) |
| Resolver core / probe | `src/` | Node (dep-free) | ✅ jsToken scrape live-verified + 8 tests |
| ByteBox backend | `../bytebox-api` | Go (asynq/pgx/R2) | ✅ built + migrated + E2E-tested |

## The flow

```
user pastes link
   │  bot: extract+validate host, send "⏳ Resolving…"
   ▼
POST /bot/ingest/terabox  (X-Bot-Token)      [bytebox-api]
   │  create/reuse ingest_jobs row, enqueue asynq "ingest:terabox"
   ▼
worker: resolve ──HTTP──▶ resolver (CF Worker, holds ndus pool)  [resolver/]
   │  scrape jsToken → shorturlinfo/share/list → dlink → CDN url
   │  source dedup (md5)? → skip download
   │  stream CDN → R2 (hash while streaming) → content dedup (sha256)
   │  commitFile(system user) → auto-enqueue transcode → mint share
   ▼
job = ready, share_url = bytebox.app/s/<token>
   │  bot polls job (or worker edits the message) → ✅ link
```

## Backend changes (in `../bytebox-api`)

- `migrations/0032_terabox_ingest.sql` — system user `00000000-…-0b0b00` + `terabox_ingest_jobs` + `terabox_ingest_dedup`.
- `internal/ingest/` — asynq task `ingest:terabox`, the resolve→download→dedup→commit→share pipeline, Telegram callback, raw-pgx job repo.
- `internal/httpapi/ingest_handlers.go` — `botAuth` middleware + `POST /bot/ingest/terabox` + `GET /bot/ingest/jobs/{id}`.
- Wired into `cmd/worker` (new `ingest` queue), `cmd/api`, `internal/config`.

New env (see `bytebox-api/.env.example`): `BYTEBOX_BOT_TOKEN`, `TERABOX_RESOLVER_URL`, `TERABOX_RESOLVER_SECRET`, `TELEGRAM_BOT_TOKEN`, `INGEST_MAX_BYTES`.

## What's tested

- **Live (2026-07-09/10):** the share-page fetch + `jsToken` scrape against the real
  page, the 302 redirect, and the anonymous gating (`code 460020 need verify`).
- **Unit:** surl extraction, all four jsToken markers, host allowlist, error mapping,
  dedup keys, the bot's link parser + ByteBox client, and the grammY bot driven by
  real updates with the network intercepted.
- **End-to-end (real Postgres + Redis + local blob store, stub resolver):**
  auth (401/400/202), job creation, idempotent re-ingest (cached link, no re-download),
  the async worker resolving → downloading → hashing → storing → minting a share, and
  **source dedup** (a different link with the same md5 → `blobs` unchanged, `refcount`
  bumped, download skipped).

The one path not runnable without a secret is the **live TeraBox resolve** (needs an
`ndus` cookie) — everything up to and past that boundary is proven.

## Run the tests

```bash
# resolver core + worker
node --test ./src/resolve.test.mjs ./resolver/worker.test.mjs
# bot
cd bot && npm install && npm test
# backend
cd ../../bytebox-api && go test ./internal/ingest/...
```

## Deploy (order)

1. **Resolver** (`resolver/`): `wrangler secret put NDUS_POOL` (free-account cookies,
   newline-separated) + `RESOLVER_SECRET`; `wrangler deploy`. Prove it:
   `NDUS=<cookie> node src/probe.mjs "<terabox link>"`.
2. **Backend**: run migration `0032`; set the new env; deploy api + worker
   (per the ByteBox backend deploy runbook).
3. **Bot** (`bot/`): fill `.env` (`TELEGRAM_BOT_TOKEN`, `BYTEBOX_API_URL`,
   `BYTEBOX_BOT_TOKEN`); `npm start` under pm2 on netsphere-prod.

## The one green-light left

The live TeraBox resolve needs a **free-account `ndus`** cookie. Get it (terabox.com →
DevTools → Application → Cookies → `ndus`) and run:

```bash
NDUS="<value>" node src/probe.mjs "https://terasharelink.com/s/17wBMhju5L-QOWro3SCCAeg"
```

A green `✓ END-TO-END OK` there is the last unproven step.

## ⚠️ Before any public launch — the real risk is legal, not code

Rehosting makes ByteBox the **host/publisher**. You need a registered DMCA agent,
a takedown pipeline (delete blob + revoke share — the plumbing exists), and a
SHA-256 blocklist in the ingest path. Cloudflare R2 AUP exposure. Near-certain iOS
re-rejection → keep this **Telegram-bot-only, off store-reviewed app builds**. See
the audit/build-spec artifact's legal section.

> The BotFather token was shared in plaintext — regenerate via `/revoke` before go-live.
