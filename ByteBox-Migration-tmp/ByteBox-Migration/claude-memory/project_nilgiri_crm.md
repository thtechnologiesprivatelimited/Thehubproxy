---
name: project-nilgiri-crm
description: Nilgiri FnV fruit & veg distribution CRM — native Kotlin staff app + React super-admin + Go backend on netsphere-prod
metadata: 
  node_type: memory
  type: project
  originSessionId: c7a1bd75-954a-446c-97f0-4f6ce4c32294
---

**Nilgiri FnV CRM** — signed agreement `NST/NILGIRI/CRM-2026/001` (13 Jun 2026, Netsphere Technologies ↔ Nilgiri FnV, a Jabalpur fruit & vegetable supplier/distributor). Contract value ₹65,000, but **Nikhil explicitly removed the budget/timeline constraint — "do the bestest, build all the features."** So: comprehensive best-in-class build, not a lean MVP.

**Two surfaces + backend:**
- **Staff Android app** — **native Kotlin + Jetpack Compose** (NOT Flutter — Nikhil chose best-native over fast). Offline-first: Room + outbox + WorkManager; Hilt, Coroutines/Flow, Retrofit, CameraX, ML Kit barcode, FCM. **Bilingual Hindi + English** everywhere (values-hi/ + per-app locale).
- **Super-Admin web panel** — React 19 + Vite + TS + Tailwind + Radix + TanStack (Router/Query/Table) + Recharts + SSE. Copy the `vehicle-duniya admin-v2` pattern.
- **Backend: Go** — Chi v5, pgx, sqlc, goose, Asynq+Valkey, JWT + MSG91 OTP, R2, slog. Copy the `[[project_unfyltered]]` `unfyltered-api` pattern.

**Hosting:** netsphere-prod Hetzner box (91.99.100.173) — see [[server_hetzner_netsphere]] — own docker-compose stack at `/srv/nilgiri-fnv/`, own Postgres DB + Valkey index, own Caddy vhost. Co-tenant with unfyltered + Shubhly. Domain TBD (suggest nilgirifnv.in).

**Domain insight (the build is shaped by this):** F&V distribution = same-day, perishable, credit-financed; **ordered ≠ packed ≠ delivered**, price discovered each dawn at mandi, 10-40% wastage. Four architectural non-negotiables: **① append-only stock ledger (signed deltas, server-authoritative — same fix-class as the StepzSync two-phone bug) · ② catch-weight/dual-UoM (kg + crates) · ③ effective-dated price history · ④ indent 4-quantity spine (ordered→packed→delivered→accepted/rejected)**. Money stored as integer paise. Fresh loose produce is GST-exempt → no tax engine (optional off-by-default GST toggle).

**13 contract modules** (Order Indents, Fulfilment, Pricing, Stock&Inventory, Driver Pickups, Packaging Count, Buffers, Lost Amount, Analytics, Reports, Users&Roles, Notifications, Master Data) **+ in-scope extras**: outlet khata (credit ledger) + supplier payables, payment capture + driver cash-up, returnable-crate balances (outlet + driver float), photo POD (photo+e-sign+GPS), opening-balance migration, auto-aggregated "buying list" (4 AM mandi sheet = highest-leverage screen).

**Repos — ALL created (private, GitHub `netsphereofficial-jpg`), under ~/Development/:**
- `nilgiri-api` (Go) — **backend core loop COMPLETE & verified end-to-end** (52 routes): auth/OTP/JWT/RBAC, master data, append-only stock ledger (idempotent on client_op_id), pricing (customer→zone→base), indents + buying-list, fulfilment/packing/deliver (stock-out+invoice+wastage+crates+payment in one tx), two-sided khata, payments+cash-up, trips/POD, dashboard KPIs, notifications. sqlc/goose; ledger entries order by `seq` (now() is constant in a tx). Run locally vs brew Postgres+Redis (no Docker on this mac); deploy stack ready for netsphere box.
- `nilgiri-admin` (React 19 + Vite + Tailwind v4 + TanStack + react-router) — **professional rewrite DONE**: design system (heritage green + gold, Plus Jakarta Sans + Noto Devanagari), reusable widget kit in `lib/ui`, grouped sidebar w/ lucide icons, **react-i18next EN/हि full bilingual** (live switch, item names too). Verified live in browser. preview launch.json name `nilgiri-admin` (port 5182).
- `nilgiri-staff-android` (Kotlin) — **builds clean (app-debug.apk)**. Compose+Material3, Hilt, Room outbox + WorkManager SyncWorker (idempotent replay), Retrofit+kotlinx.serialization, OkHttp Authenticator JWT-refresh, EncryptedSharedPreferences, bilingual values/+values-hi/. Screens: OTP login, role home, stock-in (offline), current stock, buying list. Pkg `in.nilgirifnv.staff`, minSdk26. Gradle config mirrored from `[[project_shubhly_pros]]` shubhly-pro-app (AGP 8.6.1, Kotlin 2.0.20, Hilt 2.52). **Remaining: packer pack-flow, driver trips+POD UI, payments/cash-up, FCM, QR scan, photo upload; not yet run on emulator.**

**KEY FEATURE — WhatsApp order parser** (this is THE thing that replaces their manual process): outlets send free-text Hinglish WhatsApp messages, one item/line, messy units ("Kela 12 crate", "Loki 65", "Lehsun 1 bora (50) kg ooty vala", "Pikador 500gm"). `POST /v1/indents/parse` (internal/parse) → structured lines: qty+unit+note+fuzzy item match (strips emojis, captures sourcing notes "delhi se"/"tight", normalizes 12 unit families, matches name vs name_en/name_hi/`aliases`). Admin Indents page = paste blob → review table (editable item dropdown + qty) → Create indent. Items carry `aliases text[]` (migration 0002); real 36-item catalog with Hinglish aliases via `/internal/seed-catalog`. Verified 29/29 on a real order. **2nd intake format = Excel multi-store PO matrix (rows=SKUs, cols=stores, cells=qty) — BUILT: `internal/imports` parses .xlsx via excelize, auto-detects outlet columns, matches SKUs; `POST /v1/import/po/preview` + `/commit` → one indent per store → all aggregate into one buying list. Admin "Import PO" page. Imported PO qty = retail pack count (1 unit = 1 base, no crate conv). Matcher is token-aware + leading-word weighted (fixed "Apple Shimla Baby"→Capsicum). Verified nilgiri.xlsx: 8 stores → 8 indents → buying list.**

Local dev login: phone `9999999999` code `123456` (API `MOCK_OTP=true`).

**Plan file:** `~/.claude/plans/users-itsnikhilsahu-desktop-documents-n-cuddly-sky.md` (full schema, screen lists, build phases). **Open client questions** (proceeding on defaults): who places orders (default: staff), GSTIN?, exact pricing/billing reweigh mechanics, # stock locations, day-one opening balances + item/photo/outlet list.
