# NFR Status — B6 Non-Functional Pass

Status of the non-functional test cases in **docs/02-Test-Plan-and-UAT §7 (TC-NFR-01…13)**
after the B6 NFR pass. This records what was verified on the local development box, what is
covered by an automated test in the suite, and what is deferred to staging or hardware.

**Legend**

| Marker | Meaning |
|---|---|
| ✅ verified-local | Exercised and passing on the local box (scratch Postgres :55432) this pass |
| ✅ covered-by-test `<name>` | Guarded by an automated test that runs in `go test ./...` |
| ⏳ needs-staging | Target is a staging/production measurement (load, TLS, uptime, off-box artifact) |
| 🔌 needs-hardware | Requires physical hardware (Bluetooth/LAN printer, Android device) |
| ⛔ blocked | Cannot proceed without an external prerequisite |

Test-suite invocation for the cited tests:
```sh
export TEST_DATABASE_URL=postgres://fnv@localhost:55432/fnv_test?sslmode=disable
cd backend && go test ./... -p 1
```
The 5000-line perf test is skipped under `-short`; everything else runs by default.

---

## Status table

| TC | Target (§7) | Status | Evidence |
|----|-------------|--------|----------|
| **TC-NFR-01** | 5000-line import parse+map < 60 s; progress < 2 s | ✅ verified-local · ✅ covered-by-test `TestNFR01ImportPerf` | 5000 all-matched rows imported through `POST /api/v1/imports` in **491 ms** (budget 60 s; ~122× margin). Backend contribution to the progress bar is this synchronous parse+map+persist. `backend/testsuites/b6_nfr_perf_test.go`. |
| **TC-NFR-02** | 20-label batch delivered to printer < 3 s (Bluetooth + LAN) | 🔌 needs-hardware | Requires a physical Bluetooth and LAN label printer. Render path exists (label templates / print_jobs); request-to-payload timing must be measured on-device. |
| **TC-NFR-03** | List screens (items, indents, khata, stock ledger, wastage) p95 < 1.5 s over 50 loads on staging | ⏳ needs-staging · local EXPLAIN sanity done | Local `EXPLAIN (ANALYZE)` on a stressed dataset (35 450 ledger_entries, 20 000 stock_ins, 36 000 po_lines) confirms index use on the point-lookup lists; all queries < 9 ms locally. See **§ EXPLAIN findings** below. The **p95-over-50-loads** target belongs on staging. |
| **TC-NFR-04** | Worker UI fully bilingual (Hindi/English), 48 dp touch targets, one-thumb operation | 🔌 needs-hardware | Manual review of Packer/Driver flows on the Android 10 device; touch-target measurement. Item names are stored bilingual (`items.name_en` / `name_hi`), which the API returns. |
| **TC-NFR-05** | Offline queue: 5 write types sync exactly-once; replayed request ID creates no duplicate | ✅ covered-by-test `TestIdempotentReplay` (backend half) · ⏳ needs-staging (device half) | Backend idempotency proven: replay with the same `Idempotency-Key` does not re-run the handler and returns a byte-identical response (`backend/internal/platform/idem/middleware_test.go`). The mobile offline-queue / kill-mid-sync half is a device test. |
| **TC-NFR-06** | Role isolation sweep: Admin/Supervisor/Packer/Driver/Accountant vs matrix; denials are server-side 403 | ✅ covered-by-test `TestPermissionEnforcementOverHTTP`, `TestTenantSettingsRBAC`, `TestCustomRoleLifecycle` | Per-role 403s asserted server-side (e.g. Packer→`GET /vendors`, Driver→`GET /items`, Supervisor→`POST /vendors` all 403). `backend/testsuites/b1_masters_test.go`, `b1_tenant_test.go`, `b6_test.go`. |
| **TC-NFR-07** | Tenant isolation suite: tenant-A token cannot read/mutate tenant-B data; list endpoints leak-checked | ✅ covered-by-test `TestCrossTenantReadsAreEmpty`, `TestTenantSettingsIsolation` | Tenant B sees empty vendor/khata/item lists for tenant A's data; direct-ID reads return empty; cross-tenant mutation returns 404/not-in-scope. Enforced by FORCE ROW LEVEL SECURITY + composite `(tenant_id, id)` FKs. `backend/testsuites/b1_isolation_test.go`, `b1_tenant_test.go`. |
| **TC-NFR-08** | Driver KYC: only Admin/permitted roles succeed; presigned URLs short-lived + expire; every access logged | ⏳ needs-staging | Role gating on driver endpoints exists, but **presigned-URL expiry and the media access log are storage/deployment concerns** (object store) not exercised by the FS-backed test store. Verify against the staging object store with real presigned URLs + access logging. |
| **TC-NFR-09** | Passwords hashed (argon2id/bcrypt); access tokens expire ≤ 24 h; rotated refresh token rejected on reuse | ✅ covered-by-test `TestPasswordRoundTrip`, `TestAccessTokenRoundTrip`, `TestRefreshTokenHashing` | Argon2id with per-hash salt (never plaintext); a token issued 25 h in the past is rejected as expired (12 h TTL); refresh tokens are unique per rotation and stored hashed. `backend/internal/platform/auth/auth_test.go`. |
| **TC-NFR-10** | API + admin over plain HTTP redirect to HTTPS; valid TLS via Caddy | ⏳ needs-staging | `deploy/Caddyfile` terminates TLS and Caddy auto-provisions certs + HTTP→HTTPS redirect by default. Must be verified against a deployed domain (cert + redirect on all surfaces). |
| **TC-NFR-11** | 50 parallel stock-in confirms / khata payments / crate postings on one item+vendor+store; balances == Σ(entries) exactly | ✅ verified-local · ✅ covered-by-test `TestNFR11ConcurrentKhata` (HTTP) + `TestConcurrentPostingsSerialize` (ledger unit) | New HTTP-level test fires 30 confirms + 20 payments in parallel on one vendor khata; final balance **8000** = 30×300 − 20×50, all 50 entries present, Σ(deltas) == cached balance == running balance. Passes under `-race`. `backend/testsuites/b6_nfr_concurrency_test.go`; unit primitive at `backend/internal/platform/ledger/ledger_test.go:145`. Crate-posting variant not yet driven via HTTP (same ledger engine, covered by the unit test). |
| **TC-NFR-12** | Nightly backup exists off-box; restore to scratch db; row counts match; failed-backup alert; retention config | ✅ verified-local (restore + compare) · ⏳ needs-staging (off-box artifact + alert email) | `deploy/restore-drill.sh` migrates+seeds a SOURCE db, `pg_dump`s it, restores into a fresh TARGET, and compares: all 6 key tables match source==target and vendor khata recomputes exactly. **RESULT: PASS** (see § Restore drill below). The off-box S3 leg, the break-the-job alert email, and the retention-config review remain staging tasks (`deploy/backup.sh` implements the off-box path). |
| **TC-NFR-13** | Uptime 99.5 % (03:00–22:00 IST); maintenance outside operating hours | ⏳ needs-staging | Uptime monitoring + maintenance calendar reviewed over the pilot period; not measurable locally. |

**Tally:** 3 verified-local (NFR-01, NFR-11, NFR-12) · 7 requirements with an automated covering test (NFR-01, 05-backend, 06, 07, 09, 11, 12-restore) · 5 needs-staging (NFR-03, 05-device, 08, 10, 13) · 2 needs-hardware (NFR-02, NFR-04).

---

## Restore drill (TC-NFR-12) — result

`deploy/restore-drill.sh` run against the scratch Postgres on `:55432`. Idempotent and
self-cleaning (creates its own `fnv_restore_src` / `fnv_restore_dst`, drops them on exit;
never touches `fnv_test`).

```
[5/6] Comparing key-table row counts (source vs target)…
        TABLE                SOURCE     TARGET   RESULT
        items                     3          3   MATCH
        vendors                   2          2   MATCH
        stock_ins                 3          3   MATCH
        ledger_entries            4          4   MATCH
        invoices                  1          1   MATCH
        audit_log                 2          2   MATCH
[6/6] Recomputing vendor V1 khata balance from raw ledger entries…
        source Σ(entries)     = 3000.000   (+3000 +2000 -2000 payment)
        target Σ(entries)     = 3000.000
        target cached_balance = 3000.000
 RESULT: PASS — restore is loss-free; row counts match and khata reproducible.
```

Run it with:
```sh
deploy/restore-drill.sh
# or against another cluster:
PGURL=postgres://fnv@localhost:55432/postgres?sslmode=disable deploy/restore-drill.sh
```

---

## EXPLAIN findings (TC-NFR-03) — local sanity

`EXPLAIN (ANALYZE, BUFFERS)` on the five hot list queries against a deliberately stressed
local dataset (2 tenants; 4 000 items, 400 vendors, 35 450 ledger_entries, 20 000 stock_ins,
36 000 po_lines across 60 dates, 1 500 wastage_records), with `app.tenant_id` set so the real
tenant filter is exercised.

| List query | Big-table access path | Index used? | Local exec time |
|---|---|---|---|
| Items list (`itm.listItems`) | Seq Scan on `items`, top-N heapsort | Seq scan — **planner's correct choice**: ~half the table is `status='active'`, so an index scan wouldn't help at this selectivity | ~2.4 ms |
| Day requirement (`ind.dayRequirement`) | `pos_indent` bitmap, `po_lines_po` index, `items_pkey` (Memoize) | **Yes** on the big tables; only the 60-row `indents` is seq-scanned | ~0.7 ms |
| Khata book (`vnd.khataBook`) | Index Scan `ledger_entries_account` (600 of 35 450 rows) | **Yes** | ~0.6 ms |
| Stock ledger (`stk.listStockIns`) | Index Scan `stock_ins_date` (400 of 20 000); `items_pkey` Memoize | **Yes** on `stock_ins`; `vendors` (400 rows) hash-joined via seq scan — negligible | ~0.4 ms |
| Wastage report (`anl.wastage`) | Seq Scan `wastage_records` + **Seq Scan `stock_ins` (20 000 rows) inside the rates CTE** | Partial — the avg-rate CTE full-scans `stock_ins` (4.8 ms of 8.8 ms) | ~8.8 ms |

**Observations (honest):**
1. No large table falls back to a seq-scan where an index exists for the point lookup —
   khata, stock ledger, and day requirement all use their intended indexes.
2. Two seq-scans are present but explained: (a) the items list returns ~half the rows so a
   seq scan is optimal, and (b) the wastage report's rates CTE aggregates the whole
   `stock_ins` table with no date bound — the dominant cost. If the wastage screen becomes a
   staging hotspot, scope the rates CTE to the report's date window or materialise average
   rates; there is no `(tenant_id, ts)` index on `wastage_records` (only `(tenant_id, item_id, ts)`),
   which is worth revisiting at higher volume.
3. All five finish well under 9 ms on this local dataset — but this is a single-shot local
   timing, **not** the p95-over-50-concurrent-loads-on-staging target. **TC-NFR-03's headline
   number is a staging measurement** and is not claimed as met here.

---

## Notes / what was not done

- **Crate-posting HTTP concurrency (part of TC-NFR-11):** the new HTTP concurrency test covers
  stock-in confirms + khata payments. Crate postings go through the same kernel ledger engine
  and are covered by the ledger unit test; a dedicated HTTP crate-contention test was not added.
- **NFR-08 presigned-URL expiry / media access log:** not exercised locally because the test
  media store is filesystem-backed; deferred to the staging object store.
- **All ⏳ needs-staging / 🔌 needs-hardware rows** are documented rather than attempted, per the
  B6 scope (deliver the locally-feasible pass; document the rest).
