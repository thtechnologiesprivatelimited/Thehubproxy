# Dispute Reconciliation, Risk Scoring & Capture Video — Build Plan

Plan only, no code. Written against the repo as it stands 2026-08-20.

---

## Findings that change the brief

Read these first — two of them move the build sequence.

**1. Reconciliation has no writer.** `payments` is never inserted or updated
anywhere in `apps/api/src`. The router exposes `list` and `stats` only. So the
dashboard, the status filter and the CSV export are all reading a table that
nothing populates. In production it renders empty.

Feature 1 is described as extending existing reconciliation. There is nothing to
extend yet — classification has no rows to classify. **Settlement ingestion is
the real prerequisite**, and it is not in the brief. It has to come first or
Features 1 and 2 both sit on an empty table.

**2. Feature 2 largely exists.** `apps/api/src/modules/cod/service.ts` already
does rules-based scoring at intake: repeat-phone lookup, previous cancels,
previous RTOs, high-value, new-customer, flagged-pincode, producing a 0-100
score and a low/medium/high band written to `cod_fraud_checks`. It is already
wired into the sync path, so it runs as orders land.

What is missing is the part the brief actually cares about: it does not use
discrepancy history (there is none yet), it does not consider courier, and
`FLAGGED_PINCODES` is a **hardcoded constant set**, not derived from the
seller's own data. So Feature 2 is an extension of a working scorer, not a new
build — and it is cheap once Feature 1 produces history.

**3. No order status history anywhere.** No `order_status_events` table, no
audit of status transitions. `orders.status` is a single mutable column.
Status-conflict detection needs the timeline; it has to be added.

**4. The scheduler question is already answered.** Inngest is mounted at
`/api/inngest` but effectively unused. The pattern proven in production is the
**Cloudflare cron worker → secret-guarded `/internal/*` endpoint**, currently
running keepalive, auto-sync and the daily PII retention pass. Video
auto-deletion should reuse it exactly — same shape, same guard, no new service,
no long-running process.

---

## Step 1 — Lowest-cost build per feature

### Feature 1 — Discrepancy classification

**Existing infra covers all of it.** Postgres, tRPC, the existing payments
router and dashboard. No new paid service.

**The ingestion decision is the cost decision.** Two ways to get settlement data:

- **Marketplace settlement report CSV, seller-uploaded.** Free. Every
  marketplace already produces one. Reuses the CSV import surface that exists
  for products. No new API scope, no approval, works today for Amazon, Flipkart
  and Meesho simultaneously.
- **Settlement API pull.** Amazon needs the Finance and Accounting role, which
  widens the SP-API application beyond what is currently requested and adds
  review scope to an application already carrying a PII role. Flipkart and
  Meesho each need their own credentials.

**Start with CSV.** It is free, unblocked, and covers all marketplaces at once.
API pull is a later convenience, not a prerequisite — and deferring it keeps the
Amazon application narrower, which matters while that review is pending.

**Where a naive approach adds cost:** storing every settlement line as a JSON
blob and parsing on read. Parse once at import into typed rows; the dashboard
then aggregates in SQL rather than in Node.

### Feature 2 — Order risk scoring

**Zero new cost. Pure Postgres.** No new service, no ML, no queue.

**ML is correctly ruled out**, and not only on data volume — training and serving
infra is a recurring bill for a scorer whose inputs are five counters. Rules
stay indefinitely; they are also explainable, which matters because the seller
is shown *why* an order is flagged.

**Where the current implementation will cost you:** `runCodFraudCheck` scans the
seller's order history on every incoming order. At 50 orders/day that is
invisible. At 1,000 orders/day across many tenants it is a repeated table scan on
the sync hot path.

Replace with an **incrementally-maintained rollup** (schema below): counters
keyed by dimension and value, updated on state transitions, read with four
exact-key lookups at intake. Constant-time regardless of history size, and it is
what makes seller-derived pincode flags possible at all.

**The real saving is downstream.** Feature 2 is what makes Feature 3 affordable —
see below.

### Feature 3 — Capture video

This is the only feature that can generate ongoing cost, and nearly all of it is
avoidable by construction.

**Never let video touch our servers.** Device → provider directly, using a
resumable upload URL the API mints from the seller's own token. We store a file
ID and metadata, never bytes. This eliminates storage cost, egress cost, and the
entire class of "temporary" server-side buffering that quietly becomes permanent.

**No transcoding server.** Compress on-device with `MediaRecorder`, constrained
to roughly 480p and a low bitrate — 10-15 seconds of packing proof lands around
1-2 MB. Server-side transcoding would mean either a paid media service or CPU on
a free-tier box that has none to spare. On-device is free and removes a failure
mode.

**Refuse the fallback bucket.** The tempting design is "if the seller's provider
upload fails, store it on our side and retry." That single line of reasoning is
how a zero-storage feature acquires a storage bill. If upload fails, the clip
stays queued on the device and retries there.

**Scope choice is a recurring cash decision, not a detail.** Google's restricted
Drive scopes require passing a CASA security assessment, repeated annually, at
roughly $540/year at the cheapest lab and running into thousands at higher tiers.
Requesting **`drive.file`** — per-file access to files the app itself created —
is a non-sensitive scope that **avoids restricted-scope verification and the
assessment entirely.** It is also all this feature needs, since Sellvio only ever
touches clips it uploaded. The OneDrive equivalent is
`Files.ReadWrite.AppFolder`, scoped to an app folder.

Getting this wrong costs money every year, forever, for capability the product
never uses.

**API calls are free; the seller's quota is the storage.** Both Drive and
OneDrive APIs are free to call at this volume. Supporting both is the right call
for the stated reason: a seller on a paid Workspace or 365 plan has far more
headroom than either free personal tier.

**Recording every order is the expensive default.** At 50-1,000 orders/day the
cost is not our infrastructure — it is packer time and the seller's quota. Ten
seconds of handling per order at 1,000 orders/day is several hours of labour
daily, plus 1-2 GB/day of the seller's storage. Recording only orders Feature 2
flags cuts that by whatever the flag rate is, typically an order of magnitude.

**This is the argument for the bundle.** Feature 2 is not a nice-to-have beside
Feature 3; it is the thing that makes Feature 3 economically viable. Ship the
scorer before the camera.

**Token refresh load** is negligible if refreshed lazily on use rather than on a
schedule across all tenants. Store refresh tokens with the existing
`encryptCredentials` (AES-256-GCM) — same treatment as marketplace credentials.

**Auto-deletion without a running process:** a daily pass over
`capture_videos WHERE delete_after < now() AND NOT is_flagged`, deleting from the
provider and marking the row. Triggered by the existing Cloudflare cron worker
hitting a new secret-guarded `/internal/video-retention`. The PII retention job
shipped today is the working template, down to the two-lock safety pattern.

Flagging an order must **clear `delete_after`**, so a dispute raised on day 6
does not lose its evidence on day 7. Get that ordering right or the feature
fails exactly when it matters.

---

## Step 2 — Schema diff

Additive throughout. No column drops, no type changes, no rewrites.

### `payments` — extend

```
+ discrepancy_type      enum discrepancy_type    null
+ classified_at         timestamptz              null
+ classification_source text                     null   -- 'auto' | 'seller' | 'import'
+ settlement_ref        text                     null   -- marketplace settlement id
```

```
+ enum discrepancy_type:
    payment_amount_mismatch
  | unauthorized_deduction
  | return_not_received
  | order_status_conflict
  | unclassified
```

### `payment_line_items` — new

The itemised breakdown. `payments` already has fixed columns for commission, TDS
and shipping; those stay for backward compatibility, but marketplaces invoice
many more fee types than three, and new ones appear without warning.

```
id             text pk
tenant_id      text fk -> tenants   (cascade)
payment_id     text fk -> payments  (cascade)
order_id       text fk -> orders    (cascade)
kind           text            -- 'commission' | 'shipping' | 'tds' | 'penalty' | ...
label          text            -- marketplace's own wording, kept verbatim
amount         numeric(12,2)   -- negative = deduction
is_expected    boolean         -- false => candidate unauthorized_deduction
source         text            -- 'settlement_csv' | 'api' | 'manual'
created_at     timestamptz
index (tenant_id, payment_id)
```

`is_expected = false` is what turns "the net is short by ₹40" into "there is a
₹40 fee here that your rate card does not contain."

### `order_status_events` — new

Append-only. Never updated. This is what makes a courier "returned" with no
corresponding physical receipt legible as a conflict rather than silence.

```
id            text pk
tenant_id     text fk -> tenants (cascade)
order_id      text fk -> orders  (cascade)
status        text            -- raw status as reported
normalized    text            -- mapped to our order_status vocabulary
source        text            -- 'marketplace' | 'courier' | 'seller' | 'system'
source_ref    text            -- awb, settlement id, user id
occurred_at   timestamptz     -- when the source says it happened
recorded_at   timestamptz     -- when we saw it
raw           jsonb           -- original payload, for disputes
index (tenant_id, order_id, occurred_at)
```

Conflict detection is then a query, not a new subsystem: a `returned` event from
`source='courier'` with no `source='seller'` receipt event within N days is an
`order_status_conflict`.

### `risk_signal_stats` — new

The rollup that replaces per-order history scans and makes flags seller-derived.

```
tenant_id     text
dimension     text            -- 'phone' | 'pincode' | 'courier' | 'address_hash'
value         text            -- the phone/pincode/courier itself
orders        integer default 0
delivered     integer default 0
rto           integer default 0
cancelled     integer default 0
ndr           integer default 0
discrepancies integer default 0
last_event_at timestamptz
primary key (tenant_id, dimension, value)
```

**Counting logic, concretely:**

*Maintenance* — increment on transition, never recompute:
- order created → `orders += 1` for each of its four dimension rows
- delivered / rto / cancelled → corresponding counter += 1
- NDR raised → `ndr += 1`
- payment classified as a discrepancy → `discrepancies += 1`

*At intake* — four exact primary-key lookups, no scan:
```
phone    -> rto, cancelled, discrepancies, orders
pincode  -> rto/orders ratio, discrepancies
courier  -> rto/delivered ratio for this seller
address  -> repeat-address behaviour
```

*Scoring* — extends the existing bands in `cod/service.ts` rather than replacing
them. Seller-derived thresholds replace the hardcoded set, e.g. pincode is
flagged when `orders >= 10 AND rto/orders > 2× the tenant's own mean`. A pincode
is only risky *relative to that seller's* baseline; a Tier-3 seller's normal is a
metro seller's alarm. The static `FLAGGED_PINCODES` constant retires.

Keep every contributing counter in the reason string. The seller must see
"3 previous flagged orders from this pincode", not a bare number.

### `storage_connections` — new

```
id            text pk
tenant_id     text fk -> tenants (cascade)
provider      text            -- 'google_drive' | 'onedrive'
credentials   jsonb           -- encryptCredentials(): refresh token, account id
account_email text
is_default    boolean
status        text            -- 'connected' | 'error' | 'revoked'
last_error    text
connected_at  timestamptz
unique (tenant_id, provider)
```

Deliberately separate from `channels`. Channels are sales channels with an
adapter contract about orders and inventory; conflating storage into them would
break that contract and pollute channel listing, sync and status logic.

### `capture_videos` — new

```
id               text pk
tenant_id        text fk -> tenants (cascade)
order_id         text fk -> orders  (cascade)
provider         text
provider_file_id text            -- the ID; never the blob
provider_path    text            -- SELLVIO/{date}/{order_id}_{marketplace}.mp4
marketplace      text
captured_at      timestamptz
size_bytes       integer
duration_ms      integer
is_flagged       boolean default false
delete_after     timestamptz     -- null once flagged => retained permanently
deleted_at       timestamptz
status           text            -- 'uploading' | 'stored' | 'failed' | 'deleted'
index (tenant_id, delete_after) where deleted_at is null
```

---

## Step 3 — Build sequence

Ordered by dependency first, then effort-to-value. Effort is solo-dev days.

**1. Settlement ingestion — CSV import. ~2-3 days.**
Not in the brief, but everything else is downstream of it. Parse a marketplace
settlement report into `payments` + `payment_line_items`, match to orders by
channel order ID, compute expected vs received. Until this exists the
reconciliation dashboard is decorative. No external dependency.

**2. `order_status_events` + write points. ~2 days.**
Append events from the sync path, courier polling and seller actions. Backfill
is not required; the table earns its value going forward. Nothing blocks on it.

**3. Discrepancy classification. ~2-3 days.**
Classifier over the data from 1 and 2 — rate-card comparison for unauthorized
deductions, status-timeline query for conflicts, returns cross-check for
return-not-received. Dashboard gains a type column and filter. **This is the
first step that produces visible seller value**, and it makes the existing
payments page real rather than empty.

**4. `risk_signal_stats` + scorer extension. ~2 days.**
Build the rollup, move `runCodFraudCheck` from scanning to lookups, retire
`FLAGGED_PINCODES`, add courier and discrepancy dimensions. Surface the flag on
the order list before shipping. Small because the scorer already exists — it
gains better inputs and constant-time reads.

Steps 1-4 involve **no external approvals whatsoever** and can ship while both
OAuth verifications and the Amazon SP-API review are still pending. That is the
whole point of this ordering.

**5. Storage provider adapter + first provider. ~3-4 days.**
Define a `StorageAdapter` interface mirroring the existing `ChannelAdapter`
pattern — `connect`, `getUploadUrl`, `getPlaybackUrl`, `delete` — then implement
one provider behind it. Request **`drive.file`** / `Files.ReadWrite.AppFolder`
only.

**Ship whichever provider clears verification first.** The adapter exists
precisely so that decision is deferred to whenever approval lands, and the second
provider is then a few days behind the same interface. Neither blocks the other,
and neither blocks steps 1-4.

**6. Capture and upload on device. ~3-4 days.**
`MediaRecorder` at constrained resolution and bitrate, 10-15 second cap, local
queue with retry, direct resumable upload to the provider. The API only mints
upload URLs and records metadata. Gate the capture prompt on the Feature 2 risk
flag rather than showing it for every order.

**7. Auto-deletion pass. ~0.5 days.**
Daily `/internal/video-retention`, called by the existing Cloudflare worker.
Mirror the PII retention job's two-lock pattern — env flag plus explicit
non-dry-run — and make flagging clear `delete_after` before anything can expire.
Half a day because the template already exists and is verified in production.

**8. Dashboard Capture Video section. ~1-2 days.**
List by order, play on demand via a freshly resolved provider link, show
retention state and days remaining.

---

**Total: roughly 16-21 days**, of which the first 9-10 (steps 1-4) carry no
external dependency and turn an empty reconciliation dashboard into the
product's most defensible feature.

## Sources

- [Choose Google Drive API scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)
- [Restricted scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification)
