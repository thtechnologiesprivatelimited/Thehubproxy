package testsuites

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/ledger"
	"github.com/netsphere/fnv-platform/backend/internal/platform/pgtest"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

// ledgerCheck reconciles one account three ways: the cached balance, the raw
// Σ(delta) over ledger_entries, and the caller's expected closed-form value.
// This is the zero-drift invariant reproduced from raw entries, not the cache.
func (e *env) ledgerCheck(t *testing.T, kind ledger.Kind, key, want string) {
	t.Helper()
	pool := pgtest.Pool(t)
	ctx := tenancy.WithScope(context.Background(), tenancy.Scope{TenantID: e.tenantID})
	tx, err := tenancy.Begin(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)

	var cached, summed dec.D
	if err := tx.QueryRow(ctx, `
		SELECT COALESCE(cached_balance, 0) FROM ledger_accounts
		WHERE tenant_id = current_tenant() AND kind = $1 AND key = $2`, string(kind), key).Scan(&cached); err != nil {
		t.Fatalf("%s/%s cached read: %v", kind, key, err)
	}
	if err := tx.QueryRow(ctx, `
		SELECT COALESCE(SUM(delta), 0) FROM ledger_entries
		WHERE tenant_id = current_tenant() AND kind = $1 AND key = $2`, string(kind), key).Scan(&summed); err != nil {
		t.Fatalf("%s/%s entry sum: %v", kind, key, err)
	}
	wantD := dec.MustNew(want)
	if !cached.Equal(summed) {
		t.Fatalf("%s/%s drift: cached=%s Σentries=%s", kind, key, cached, summed)
	}
	if !summed.Equal(wantD) {
		t.Fatalf("%s/%s = %s (Σentries), want %s", kind, key, summed, want)
	}
}

func (e *env) auditCount(t *testing.T, action, entityID string) int {
	t.Helper()
	pool := pgtest.Pool(t)
	ctx := tenancy.WithScope(context.Background(), tenancy.Scope{TenantID: e.tenantID})
	tx, err := tenancy.Begin(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	var n int
	if err := tx.QueryRow(ctx, `
		SELECT COUNT(*) FROM audit_log
		WHERE tenant_id = current_tenant() AND action = $1 AND entity_id = $2`, action, entityID).Scan(&n); err != nil {
		t.Fatalf("audit count %s/%s: %v", action, entityID, err)
	}
	return n
}

// TestPurchaseEditPreStockIn covers the pre-stock-in edit (FR-PUR-11 part 1):
// qty/rate/crates edit persists, amount recomputes, and the vendor crate
// balance stays exact via a compensating crate delta — reconciled from raw
// ledger entries.
func TestPurchaseEditPreStockIn(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)
	day := "2026-08-01"

	_, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Edit Mandi", "type": "mandi", "phone": "9555551001"}, "")
	vendorID := body["id"].(string)

	// Buy 100 kg @ 30, 5 crates. Crates post to crate_vendor at save.
	rec, body := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/purchases", map[string]any{
		"vendorId": vendorID, "fulfilmentDate": day,
		"lines": []map[string]any{{"itemId": appleID, "qty": "100", "rate": "30", "cratesTaken": 5}},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("purchase: %d %s", rec.Code, rec.Body.String())
	}
	purchaseID := body["id"].(string)
	lineID := body["lineIds"].([]any)[0].(string)
	crateKey := vendorID + "/crate"
	e.ledgerCheck(t, ledger.CrateVendor, crateKey, "5")

	// Edit: qty 100→120, rate 30→28, crates 5→7. amount must recompute to 3360.
	rec, _ = e.call(t, rbac.RoleSupervisor, http.MethodPatch, "/purchases/"+purchaseID, map[string]any{
		"lines": []map[string]any{{"lineId": lineID, "qty": "120", "rate": "28", "cratesTaken": 7}},
	}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("edit: %d %s", rec.Code, rec.Body.String())
	}

	// Persisted line reflects the edit and the recomputed amount.
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodGet, "/purchases?date="+day, nil, "")
	pline := body["purchases"].([]any)[0].(map[string]any)["lines"].([]any)[0].(map[string]any)
	if pline["qty"] != "120" || pline["rate"] != "28" || pline["amount"] != "3360" || pline["cratesTaken"].(float64) != 7 {
		t.Fatalf("edited line = %v (want qty 120 rate 28 amount 3360 crates 7)", pline)
	}

	// Crate balance: 5 (save) + 2 (compensating +2 delta) = 7, reconciled from
	// raw entries (two entries, one purchase + one purchase_edit).
	e.ledgerCheck(t, ledger.CrateVendor, crateKey, "7")

	// Audit trail exists.
	if n := e.auditCount(t, "purchase.edited", purchaseID); n != 1 {
		t.Fatalf("purchase.edited audit rows = %d, want 1", n)
	}

	// Whole-ledger zero-drift.
	e.assertNoDrift(t)
}

// TestPurchaseCorrectionGuards covers the guards (FR-PUR-11): once a stock-in
// is confirmed, the plain edit and void are blocked with 409, and the Admin
// correction is rejected for a Supervisor-level role with 403.
func TestPurchaseCorrectionGuards(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)
	day := "2026-08-02"

	purchaseID, lineID, vendorID := e.buyAndConfirm(t, appleID, day, "100", "30", 4)
	_ = vendorID
	_ = lineID

	// Edit after confirmation: 409.
	rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPatch, "/purchases/"+purchaseID, map[string]any{
		"lines": []map[string]any{{"lineId": lineID, "qty": "90"}},
	}, "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("edit after stock-in: %d, want 409", rec.Code)
	}
	// Void after confirmation: 409 (the promise the correction fulfils).
	rec, _ = e.call(t, rbac.RoleSupervisor, http.MethodPost, "/purchases/"+purchaseID+"/void", nil, "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("void after stock-in: %d, want 409", rec.Code)
	}
	// Admin correction as a Supervisor-level role (PUR=Write): 403.
	rec, _ = e.call(t, rbac.RoleSupervisor, http.MethodPost, "/purchases/"+purchaseID+"/admin-correct",
		map[string]any{"reason": "test"}, "")
	if rec.Code != http.StatusForbidden {
		t.Fatalf("supervisor admin-correct: %d, want 403", rec.Code)
	}
}

// TestAdminCorrectionZeroDrift covers the post-stock-in Admin correction
// (FR-PUR-11 part 2): after a stock-in is confirmed (khata credit + /U stock +
// crates posted), an Admin correction returns the vendor khata, the /U stock,
// and the crate balance ALL to their pre-purchase values, verified by
// recomputing Σ(delta) from raw ledger entries. The audit row is asserted.
func TestAdminCorrectionZeroDrift(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)
	day := "2026-08-03"

	purchaseID, _, vendorID := e.buyAndConfirm(t, appleID, day, "120", "30", 6)
	khataKey := vendorID
	crateKey := vendorID + "/crate"
	stockKey := appleID + "/A"

	// After confirm: khata credited 120*30=3600 (no payment); /U = 120; crates = 6.
	e.ledgerCheck(t, ledger.VendorKhata, khataKey, "3600")
	e.ledgerCheck(t, ledger.StockItem, stockKey, "120")
	e.ledgerCheck(t, ledger.CrateVendor, crateKey, "6")

	// Admin corrects the confirmed purchase.
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/purchases/"+purchaseID+"/admin-correct",
		map[string]any{"reason": "wrong vendor"}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("admin-correct: %d %s", rec.Code, rec.Body.String())
	}
	if body["reversedKhata"] != "-3600" || body["reversedStockU"] != "-120" || body["reversedCrates"].(float64) != -6 {
		t.Fatalf("correction response = %v", body)
	}

	// Every account is back to its pre-purchase value (0), reconciled from raw
	// entries: Σ(delta) == cached_balance == expected.
	e.ledgerCheck(t, ledger.VendorKhata, khataKey, "0")
	e.ledgerCheck(t, ledger.StockItem, stockKey, "0")
	e.ledgerCheck(t, ledger.CrateVendor, crateKey, "0")

	// The purchase is voided.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/purchases?date="+day, nil, "")
	if body["purchases"].([]any)[0].(map[string]any)["status"] != "voided" {
		t.Fatalf("purchase not voided after correction: %v", body["purchases"])
	}

	// The Admin correction is audited.
	if n := e.auditCount(t, "purchase.corrected", purchaseID); n != 1 {
		t.Fatalf("purchase.corrected audit rows = %d, want 1", n)
	}

	// A second correction is rejected (already voided).
	rec, _ = e.call(t, rbac.RoleAdmin, http.MethodPost, "/purchases/"+purchaseID+"/admin-correct", nil, "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("double correction: %d, want 409", rec.Code)
	}

	// Whole-ledger zero-drift.
	e.assertNoDrift(t)
}

// buyAndConfirm records a purchase (no payment) and confirms a stock-in for
// the whole quantity so the khata credit + /U stock post. Returns the
// purchase id, its line id, and the vendor id.
func (e *env) buyAndConfirm(t *testing.T, itemID, day, qty, rate string, crates int) (purchaseID, lineID, vendorID string) {
	t.Helper()
	phone := "9" + strings.ReplaceAll(day, "-", "")[1:] // 9 + yyyymmdd-ish → 9-digit
	_, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Correct Mandi " + day, "type": "mandi", "phone": phone}, "")
	vendorID = body["id"].(string)

	rec, body := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/purchases", map[string]any{
		"vendorId": vendorID, "fulfilmentDate": day,
		"lines": []map[string]any{{"itemId": itemID, "qty": qty, "rate": rate, "cratesTaken": crates}},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("buyAndConfirm purchase: %d %s", rec.Code, rec.Body.String())
	}
	purchaseID = body["id"].(string)
	lineID = body["lineIds"].([]any)[0].(string)

	// Stock-in for the exact qty (0 crates on the crate tare, purchase line
	// carries the crates), then confirm.
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodPost, "/stock-ins", map[string]any{
		"fulfilmentDate": day, "vendorId": vendorID, "purchaseLineId": lineID,
		"itemId": itemID, "grossQty": qty, "crateCount": 0, "rate": rate,
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("buyAndConfirm stock-in: %d %s", rec.Code, rec.Body.String())
	}
	stockInID := body["id"].(string)
	// The Supervisor recorded this purchase, so the gate refuses them — which
	// is the control working. Somebody else checks it in.
	e.gateForTest(t, stockInID)
	rec, _ = e.call(t, rbac.RoleSupervisor, http.MethodPost, "/stock-ins/"+stockInID+"/confirm", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("buyAndConfirm confirm: %d", rec.Code)
	}
	return purchaseID, lineID, vendorID
}

// assertNoDrift runs the ledger.Verify invariant across every account.
func (e *env) assertNoDrift(t *testing.T) {
	t.Helper()
	pool := pgtest.Pool(t)
	ctx := tenancy.WithScope(context.Background(), tenancy.Scope{TenantID: e.tenantID})
	tx, err := tenancy.Begin(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	drifts, err := ledger.Verify(ctx, tx)
	if err != nil {
		t.Fatal(err)
	}
	if len(drifts) != 0 {
		t.Fatalf("ledger drift: %+v", drifts)
	}
}
