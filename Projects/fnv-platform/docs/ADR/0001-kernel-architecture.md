# ADR 0001 — Kernel-first architecture

Date: 2026-07-15 · Status: accepted

## Decisions

1. **One posting engine for all three ledgers.** Stock (FR-STK-04/05), khata
   (FR-VND-05), and crates (FR-CRT-01/02) share `platform/ledger`: append-only
   entries (DB trigger blocks UPDATE/DELETE), per-account row-lock
   serialization (FR-NFR-17), cached balances maintained in the posting
   transaction and reproducible from entries alone (`ledger.Verify`, nightly
   job). Negative-balance policy per account kind: physical balances reject,
   khata allows (pay-at-purchase advances).

2. **Tenant isolation twice.** Application layer: `tenancy.Scope` from the JWT
   `tid` claim; `tenancy.Begin` is the only way modules open a transaction and
   it sets `app.tenant_id`. Database layer: RLS policies on every tenant table
   plus composite FKs `(tenant_id, id)` so cross-tenant references are
   schema-impossible. Platform operations (tenant creation, maintenance jobs)
   use `tenancy.BeginPlatform`, reserved for platformctl and kernel jobs.

3. **Route manifest drives RBAC.** Every route declares (module, level,
   ownership resolver) at registration; the middleware enforces the SRS 4.2
   matrix server-side (FR-USR-04). WriteOwn roles get OwnOnly-scoped reads and
   ownership-checked writes. The manifest also feeds the permission-sweep test
   suite and OpenAPI generation.

4. **Idempotency as middleware.** Every mutating endpoint requires a UUID
   `Idempotency-Key`; replays return the stored response byte-identical;
   mutated-body reuse is 422; 5xx outcomes release the key so retries can
   succeed (FR-NFR-06/07). This is the server half of the mobile outbox.

5. **Channel formats are configuration.** One `generic_xlsx` adapter,
   per-channel versioned `FormatConfig` mapping header titles to system
   fields. Locking real marketplace layouts when sample files arrive (Q-05)
   is a config + fixture change.

6. **Gap-free numbers allocate at issue time.** `numseries.Allocate` runs
   inside the transaction that finalizes the document; rollbacks return the
   number (FR-INV-02) — drafts never consume one.

7. **Feature addition is one package per surface.** Backend
   `modules/<x>.Register(registrar, deps)`; web `src/modules/<x>` +
   registry entry; mobile `feature_<x>` package. No core edits to add a
   module.
