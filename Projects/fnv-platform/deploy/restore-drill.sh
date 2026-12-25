#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# TC-NFR-12 — Backup / restore drill (SRS 11.4, FR-NFR-13).
#
# Proves that a pg_dump of a fully-migrated, seeded FnV database can be restored
# into a fresh database with ZERO data loss: key-table row counts match
# source==target exactly, and a vendor khata balance recomputed from raw ledger
# entries survives the round-trip. This is the LOCAL, self-contained twin of the
# production nightly (deploy/backup.sh): same dump mechanism, no off-box S3 leg.
#
# It is fully idempotent and self-cleaning: it creates its own scratch SOURCE and
# TARGET databases (names below), runs every backend/migrations/*.sql against the
# source in filename order, seeds representative data, dumps, restores, compares,
# then DROPs both scratch databases on exit — success or failure. It never
# touches fnv_test / fnv_dev.
#
# Usage:
#   deploy/restore-drill.sh
#   PGURL=postgres://fnv@localhost:55432/postgres?sslmode=disable deploy/restore-drill.sh
#
# Defaults target the README "scratch Postgres" recipe on :55432.
# Requires: psql, pg_dump, createdb, dropdb on PATH (postgresql@16); a running
# server reachable via the admin/maintenance URL below with rights to CREATE DB.
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

# LC_ALL=C matches the scratch cluster's libc "C" collation (README).
export LC_ALL=C

# ── Config ───────────────────────────────────────────────────────────────────
# Admin connection used to create/drop the scratch databases. Must point at a
# database that already exists (e.g. `postgres`) on the target cluster.
PGURL="${PGURL:-postgres://fnv@localhost:55432/postgres?sslmode=disable}"

# Dedicated scratch db names — NOT fnv_test, so a run can never clobber the suite.
SRC_DB="${SRC_DB:-fnv_restore_src}"
DST_DB="${DST_DB:-fnv_restore_dst}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
MIGRATIONS_DIR="${REPO_ROOT}/backend/migrations"
DUMP_FILE="$(mktemp -t fnv-restore-drill.XXXXXX.dump)"

# Key tables whose row counts must match source==target (per TC-NFR-12).
KEY_TABLES=(items vendors stock_ins ledger_entries invoices audit_log)

# ── Helpers ──────────────────────────────────────────────────────────────────
# Rewrite the /dbname path of PGURL to point at a specific database.
db_url() { echo "${PGURL%/*}/$1"; }

# psql against the admin db, quiet, single transaction off (for CREATE/DROP DB).
adm() { psql "${PGURL}" -v ON_ERROR_STOP=1 -q "$@"; }

# psql against a named scratch db, superuser-scoped platform op so the FORCE-RLS
# policies (WITH CHECK) accept our seed inserts regardless of role.
run_sql() {
  local db="$1"; shift
  PGOPTIONS="-c app.platform_op=true" \
    psql "$(db_url "${db}")" -v ON_ERROR_STOP=1 -q -X "$@"
}

# Scalar query helper: prints a single value with no decoration.
scalar() {
  local db="$1" q="$2"
  PGOPTIONS="-c app.platform_op=true" \
    psql "$(db_url "${db}")" -v ON_ERROR_STOP=1 -X -tA -c "${q}"
}

cleanup() {
  rm -f "${DUMP_FILE}" 2>/dev/null || true
  # Drop scratch dbs; ignore errors so cleanup is best-effort on any exit path.
  adm -c "DROP DATABASE IF EXISTS ${DST_DB} WITH (FORCE);" >/dev/null 2>&1 || true
  adm -c "DROP DATABASE IF EXISTS ${SRC_DB} WITH (FORCE);" >/dev/null 2>&1 || true
}
trap cleanup EXIT

fail() { echo "  ✗ $*"; FAILURES=$((FAILURES + 1)); }
ok()   { echo "  ✓ $*"; }

# ── 0. Preflight ─────────────────────────────────────────────────────────────
for bin in psql pg_dump; do
  command -v "${bin}" >/dev/null 2>&1 || { echo "restore-drill: '${bin}' not on PATH" >&2; exit 2; }
done
adm -c "SELECT 1;" >/dev/null 2>&1 || { echo "restore-drill: cannot reach ${PGURL}" >&2; exit 2; }

echo "═══════════════════════════════════════════════════════════════════════"
echo " TC-NFR-12  Restore drill   src=${SRC_DB}  dst=${DST_DB}"
echo "═══════════════════════════════════════════════════════════════════════"

FAILURES=0

# ── 1. Fresh SOURCE db + all migrations ──────────────────────────────────────
echo "[1/6] Creating fresh SOURCE db and applying migrations…"
adm -c "DROP DATABASE IF EXISTS ${SRC_DB} WITH (FORCE);"
adm -c "CREATE DATABASE ${SRC_DB};"
mig_count=0
for f in $(ls "${MIGRATIONS_DIR}"/*.sql | sort); do
  run_sql "${SRC_DB}" -f "${f}"
  mig_count=$((mig_count + 1))
done
ok "applied ${mig_count} migrations"

# ── 2. Seed representative data ──────────────────────────────────────────────
# Minimal but representative: one tenant, a few items/vendors, confirmed
# stock-ins, matching vendor-khata ledger entries (credits) + a payment (debit),
# an invoice, and audit-log rows. Deterministic UUIDs keep the SQL readable and
# the recompute checkable. app.platform_op=true (set via run_sql) satisfies RLS.
echo "[2/6] Seeding representative data into SOURCE…"
run_sql "${SRC_DB}" <<'SQL'
BEGIN;

-- Tenant
INSERT INTO tenants (id, name)
VALUES ('11111111-1111-1111-1111-111111111111', 'Nilgiri FnV (drill)');

-- Items (3)
INSERT INTO items (tenant_id, id, product_code, name_en, name_hi, crate_kg) VALUES
 ('11111111-1111-1111-1111-111111111111','a0000000-0000-0000-0000-000000000001','APL','Apple','seb',20),
 ('11111111-1111-1111-1111-111111111111','a0000000-0000-0000-0000-000000000002','BNS','Beans','sem',NULL),
 ('11111111-1111-1111-1111-111111111111','a0000000-0000-0000-0000-000000000003','TMT','Tomato','tamatar',25);

-- Vendors (2); vendor V1 is the one whose khata we recompute.
INSERT INTO vendors (tenant_id, id, name, type, phone, opening_balance) VALUES
 ('11111111-1111-1111-1111-111111111111','b0000000-0000-0000-0000-000000000001','Ramesh Traders','mandi','9111100001',0),
 ('11111111-1111-1111-1111-111111111111','b0000000-0000-0000-0000-000000000002','Anand Farm','farm','9111100002',0);

-- Ledger accounts for vendor khata (cached balance maintained alongside entries).
INSERT INTO ledger_accounts (tenant_id, kind, key, cached_balance) VALUES
 ('11111111-1111-1111-1111-111111111111','vendor_khata','b0000000-0000-0000-0000-000000000001',0),
 ('11111111-1111-1111-1111-111111111111','vendor_khata','b0000000-0000-0000-0000-000000000002',0);

-- Confirmed stock-ins (3): two against vendor V1, one against V2.
--   V1: 100kg @ 30 = 3000 ; 50kg @ 40 = 2000  → khata credit 5000
--   V2: 60kg  @ 20 = 1200                      → khata credit 1200
INSERT INTO stock_ins
  (tenant_id, id, fulfilment_date, vendor_id, item_id, qty, rate, status, confirmed_at) VALUES
 ('11111111-1111-1111-1111-111111111111','c0000000-0000-0000-0000-000000000001','2026-07-16',
  'b0000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001',100,30,'confirmed',now()),
 ('11111111-1111-1111-1111-111111111111','c0000000-0000-0000-0000-000000000002','2026-07-16',
  'b0000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000002',50,40,'confirmed',now()),
 ('11111111-1111-1111-1111-111111111111','c0000000-0000-0000-0000-000000000003','2026-07-16',
  'b0000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-000000000003',60,20,'confirmed',now());

-- Vendor-khata ledger entries. Credits (+) for purchases, a debit (-) for a
-- part payment on V1. Balance is reproducible from these entries alone.
--   V1:  +3000 +2000 -2000(payment) = 3000
--   V2:  +1200                       = 1200
INSERT INTO ledger_entries (tenant_id, id, kind, key, delta, ref_type, ref_id) VALUES
 ('11111111-1111-1111-1111-111111111111','d0000000-0000-0000-0000-000000000001','vendor_khata','b0000000-0000-0000-0000-000000000001', 3000,'stock_in','c0000000-0000-0000-0000-000000000001'),
 ('11111111-1111-1111-1111-111111111111','d0000000-0000-0000-0000-000000000002','vendor_khata','b0000000-0000-0000-0000-000000000001', 2000,'stock_in','c0000000-0000-0000-0000-000000000002'),
 ('11111111-1111-1111-1111-111111111111','d0000000-0000-0000-0000-000000000003','vendor_khata','b0000000-0000-0000-0000-000000000001',-2000,'payment','pay-0001'),
 ('11111111-1111-1111-1111-111111111111','d0000000-0000-0000-0000-000000000004','vendor_khata','b0000000-0000-0000-0000-000000000002', 1200,'stock_in','c0000000-0000-0000-0000-000000000003');

-- Keep cached balances consistent with entries (so a full app-level Verify would pass).
UPDATE ledger_accounts SET cached_balance = 3000
  WHERE tenant_id='11111111-1111-1111-1111-111111111111' AND kind='vendor_khata' AND key='b0000000-0000-0000-0000-000000000001';
UPDATE ledger_accounts SET cached_balance = 1200
  WHERE tenant_id='11111111-1111-1111-1111-111111111111' AND kind='vendor_khata' AND key='b0000000-0000-0000-0000-000000000002';

-- Channel + store + indent + PO are prerequisites for an invoice FK chain.
INSERT INTO channels (tenant_id, id, code, name, id_scheme)
VALUES ('11111111-1111-1111-1111-111111111111','e0000000-0000-0000-0000-000000000001','BLINKIT','Blinkit','own');
INSERT INTO stores (tenant_id, id, channel_id, store_code, name)
VALUES ('11111111-1111-1111-1111-111111111111','f0000000-0000-0000-0000-000000000001',
        'e0000000-0000-0000-0000-000000000001','JBP-01','Jabalpur 01');
INSERT INTO indents (tenant_id, id, channel_id, fulfilment_date, source)
VALUES ('11111111-1111-1111-1111-111111111111','06000000-0000-0000-0000-000000000001',
        'e0000000-0000-0000-0000-000000000001','2026-07-16','manual');
INSERT INTO pos (tenant_id, id, indent_id, store_id, po_number)
VALUES ('11111111-1111-1111-1111-111111111111','07000000-0000-0000-0000-000000000001',
        '06000000-0000-0000-0000-000000000001','f0000000-0000-0000-0000-000000000001','PO-0001');

-- Invoice (1) with a line.
INSERT INTO invoices (tenant_id, id, channel_id, store_id, po_id, fulfilment_date, series_key, status, totals)
VALUES ('11111111-1111-1111-1111-111111111111','08000000-0000-0000-0000-000000000001',
        'e0000000-0000-0000-0000-000000000001','f0000000-0000-0000-0000-000000000001',
        '07000000-0000-0000-0000-000000000001','2026-07-16','BLINKIT-JBP-01','draft',
        '{"grandTotal":"5000.00"}');
INSERT INTO invoice_lines
  (tenant_id, id, invoice_id, item_id, grade, dispatched_qty, billable_qty, rate, amount)
VALUES ('11111111-1111-1111-1111-111111111111','09000000-0000-0000-0000-000000000001',
        '08000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001',
        'A',100,100,50,5000);

-- Audit-log rows (2).
INSERT INTO audit_log (tenant_id, id, action, entity, entity_id, after) VALUES
 ('11111111-1111-1111-1111-111111111111','0a000000-0000-0000-0000-000000000001','create','item','a0000000-0000-0000-0000-000000000001','{"productCode":"APL"}'),
 ('11111111-1111-1111-1111-111111111111','0a000000-0000-0000-0000-000000000002','confirm','stock_in','c0000000-0000-0000-0000-000000000001','{"status":"confirmed"}');

COMMIT;
SQL
ok "seeded 1 tenant, 3 items, 2 vendors, 3 stock-ins, 4 ledger entries, 1 invoice, 2 audit rows"

# Capture the invoice_lines column list so amount checks are self-documenting.
SRC_KHATA_V1="$(scalar "${SRC_DB}" "SELECT COALESCE(SUM(delta),0)::text FROM ledger_entries WHERE kind='vendor_khata' AND key='b0000000-0000-0000-0000-000000000001';")"

# ── 3. pg_dump the SOURCE ────────────────────────────────────────────────────
# Custom format (-Fc) mirrors a real operational dump and restores cleanly with
# --no-owner into a fresh db regardless of role. Superuser bypasses FORCE RLS so
# every tenant row is dumped.
echo "[3/6] pg_dump SOURCE → ${DUMP_FILE##*/}…"
pg_dump "$(db_url "${SRC_DB}")" -Fc --no-owner --no-privileges -f "${DUMP_FILE}"
dump_bytes="$(wc -c < "${DUMP_FILE}" | tr -d ' ')"
ok "dump written (${dump_bytes} bytes)"

# ── 4. Fresh TARGET db + restore ─────────────────────────────────────────────
echo "[4/6] Creating fresh TARGET db and restoring dump…"
adm -c "DROP DATABASE IF EXISTS ${DST_DB} WITH (FORCE);"
adm -c "CREATE DATABASE ${DST_DB};"
# pg_restore with platform_op set so any triggers/policies evaluated on load pass.
PGOPTIONS="-c app.platform_op=true" \
  pg_restore --no-owner --no-privileges --exit-on-error \
    -d "$(db_url "${DST_DB}")" "${DUMP_FILE}"
ok "restore completed"

# ── 5. COMPARE: row counts of key tables (source == target) ──────────────────
echo "[5/6] Comparing key-table row counts (source vs target)…"
printf "        %-16s %10s %10s   %s\n" "TABLE" "SOURCE" "TARGET" "RESULT"
printf "        %-16s %10s %10s   %s\n" "----------------" "----------" "----------" "------"
for tbl in "${KEY_TABLES[@]}"; do
  s="$(scalar "${SRC_DB}" "SELECT count(*) FROM ${tbl};")"
  d="$(scalar "${DST_DB}" "SELECT count(*) FROM ${tbl};")"
  if [ "${s}" = "${d}" ]; then
    printf "        %-16s %10s %10s   %s\n" "${tbl}" "${s}" "${d}" "MATCH"
  else
    printf "        %-16s %10s %10s   %s\n" "${tbl}" "${s}" "${d}" "MISMATCH"
    fail "row-count mismatch on ${tbl}: source=${s} target=${d}"
  fi
done

# ── 6. COMPARE: vendor khata recomputed from raw entries ─────────────────────
echo "[6/6] Recomputing vendor V1 khata balance from raw ledger entries…"
DST_KHATA_V1="$(scalar "${DST_DB}" "SELECT COALESCE(SUM(delta),0)::text FROM ledger_entries WHERE kind='vendor_khata' AND key='b0000000-0000-0000-0000-000000000001';")"
DST_CACHED_V1="$(scalar "${DST_DB}" "SELECT cached_balance::text FROM ledger_accounts WHERE kind='vendor_khata' AND key='b0000000-0000-0000-0000-000000000001';")"
EXPECTED_V1="3000"

echo "        source Σ(entries)     = ${SRC_KHATA_V1}"
echo "        target Σ(entries)     = ${DST_KHATA_V1}"
echo "        target cached_balance = ${DST_CACHED_V1}"
echo "        expected              = ${EXPECTED_V1}"

# Normalise numeric text (3000 vs 3000.000) via psql arithmetic comparison.
eq_num() { [ "$(scalar "${DST_DB}" "SELECT ($1 = $2);")" = "t" ]; }
if eq_num "${SRC_KHATA_V1}" "${DST_KHATA_V1}"; then
  ok "source Σ(entries) == target Σ(entries)"
else
  fail "khata entry-sum drifted across restore: ${SRC_KHATA_V1} vs ${DST_KHATA_V1}"
fi
if eq_num "${DST_KHATA_V1}" "${EXPECTED_V1}"; then
  ok "target Σ(entries) == expected ${EXPECTED_V1}"
else
  fail "target khata sum != expected: ${DST_KHATA_V1} vs ${EXPECTED_V1}"
fi
if eq_num "${DST_CACHED_V1}" "${DST_KHATA_V1}"; then
  ok "target cached_balance reproducible from entries"
else
  fail "cached_balance != Σ(entries) after restore: ${DST_CACHED_V1} vs ${DST_KHATA_V1}"
fi

# ── Summary ──────────────────────────────────────────────────────────────────
echo "═══════════════════════════════════════════════════════════════════════"
if [ "${FAILURES}" -eq 0 ]; then
  echo " RESULT: PASS  — restore is loss-free; row counts match and khata reproducible."
  echo "═══════════════════════════════════════════════════════════════════════"
  exit 0
else
  echo " RESULT: FAIL  — ${FAILURES} check(s) failed (see ✗ above)."
  echo "═══════════════════════════════════════════════════════════════════════"
  exit 1
fi
