# FnV Platform

Multi-tenant, white-label fulfilment ERP + CRM for fruits-and-vegetables distributors supplying
quick-commerce marketplaces (Blinkit, Flipkart, Zepto, Swiggy Instamart). Tenant #1: Nilgiri FnV, Jabalpur.

The product covers the full daily cycle: D-1 indent import → purchase planning → mandi procurement
(with pay-at-purchase) → stock-in → grading → packing → barcode labels → store-wise segregation →
dispatch → RTV & loss → invoicing → vendor khata → analytics, plus a light CRM layer
(contacts, notes, follow-ups) and full white-label tenancy.

Requirements live in `docs/` (SRS, Test Plan & UAT, Client Scope, Traceability Matrix).
The build plan and architecture decisions are summarized in `docs/ADR/`.

## Layout

| Path | What |
|---|---|
| `backend/` | Go REST API + asynq worker + `platformctl` operator CLI |
| `backend/internal/platform/` | The kernel: tenancy, auth, RBAC, ledgers, idempotency, adapters, jobs |
| `backend/internal/modules/` | One package per business module (itm, chn, vnd, ind, pur, stk, grd, crt, pck, bar, seg, dsp, rtv, inv, anl, usr, ten, crm) |
| `admin-web/` | React 18 + TypeScript + Vite admin panel |
| `mobile/` | React Native + Expo app (Supervisor / Packer / Driver / Admin) |
| `fixtures/` | Channel file fixtures shared by Go tests and QA seeds |
| `deploy/` | Docker Compose stacks, Caddyfile, backup runbook |

## Dev quickstart

```sh
# backend (unit tests run without a database; DB suites need TEST_DATABASE_URL)
cd backend && go build ./... && go test ./...

# full stack (requires Docker)
docker compose -f deploy/docker-compose.dev.yml up -d
export TEST_DATABASE_URL=postgres://fnv:fnv@localhost:5432/fnv_test?sslmode=disable
cd backend && go test ./...

# no Docker? scratch Postgres via Homebrew (postgresql@16), throwaway data dir:
export PATH="/opt/homebrew/opt/postgresql@16/bin:$PATH" LC_ALL=C
initdb -D /tmp/fnv-pgtest -U fnv --auth=trust -E UTF8
pg_ctl -D /tmp/fnv-pgtest -l /tmp/fnv-pgtest.log -o "-p 55432 -k /tmp/fnv-pgtest" start
createdb -h localhost -p 55432 -U fnv fnv_test
export TEST_DATABASE_URL=postgres://fnv@localhost:55432/fnv_test?sslmode=disable
# (tests connect as an auto-created NON-superuser role so RLS is exercised)
# stop with: pg_ctl -D /tmp/fnv-pgtest stop

# admin web
cd admin-web && npm install && npm run dev

# mobile
cd mobile/app && npm install && npx expo start
```

## Invariants (enforced, not aspirational)

1. Every row is tenant-scoped; FKs are composite `(tenant_id, id)` — cross-tenant references are schema-impossible.
2. Ledgers (stock, khata, crate) are append-only; corrections are compensating reversals; balances are reproducible from entries alone.
3. Every mutating endpoint is idempotent via client `Idempotency-Key`.
4. Money is `NUMERIC(14,2)`, quantities `NUMERIC(14,3)`; floats are banned for both.
5. Permissions are enforced server-side per endpoint from the route manifest; UI hiding is never the only control.
