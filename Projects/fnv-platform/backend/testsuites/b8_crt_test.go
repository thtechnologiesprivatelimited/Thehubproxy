package testsuites

import (
	"net/http"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/ledger"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// TestCrateOpeningDashboardAndAdjustment covers the M8 close: opening-balance
// seeding (FR-CRT-07), the store-side dashboard with returned/adjusted totals
// and ageing (FR-CRT-06 / FR-CRT-02), the Admin damaged adjustment
// (FR-CRT-09), and the non-negative guard (FR-CRT-05).
func TestCrateOpeningDashboardAndAdjustment(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)

	_, vBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Crate Vendor 1", "type": "mandi", "phone": "9333300001"}, "")
	v1 := vBody["id"].(string)
	rec, sBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/channels/"+blinkit+"/stores",
		map[string]any{"storeCode": "JBP-S1", "name": "Store One"}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("store create: %d", rec.Code)
	}
	s1 := sBody["id"].(string)

	// FR-CRT-07: seed opening balances — V1 5 crates, S1 10 crates, S1 2 boxes.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/crates/opening-balances", map[string]any{
		"entries": []map[string]any{
			{"scope": "vendor", "id": v1, "assetType": "crate", "count": 5},
			{"scope": "store", "id": s1, "assetType": "crate", "count": 10},
			{"scope": "store", "id": s1, "assetType": "insulated_box", "count": 2},
		},
	}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("opening balances: %d", rec.Code)
	}
	// Re-seeding an already-seeded account is rejected (no double-count).
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/crates/opening-balances", map[string]any{
		"entries": []map[string]any{{"scope": "vendor", "id": v1, "assetType": "crate", "count": 5}},
	}, ""); rec.Code != http.StatusConflict {
		t.Fatalf("re-seed: %d, want 409", rec.Code)
	}
	e.ledgerCheck(t, ledger.CrateVendor, v1+"/crate", "5")
	e.ledgerCheck(t, ledger.CrateStore, s1+"/crate", "10")
	e.ledgerCheck(t, ledger.CrateStore, s1+"/insulated_box", "2")

	// A Driver returns 3 crates (combines with the opening: 10 − 3 = 7).
	if rec, _ := e.call(t, rbac.RoleDriver, http.MethodPost, "/crates/store-returns",
		map[string]any{"storeId": s1, "assetType": "crate", "count": 3}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("store return: %d", rec.Code)
	}
	// FR-CRT-05: a return beyond the outstanding balance is rejected.
	if rec, _ := e.call(t, rbac.RoleDriver, http.MethodPost, "/crates/store-returns",
		map[string]any{"storeId": s1, "assetType": "crate", "count": 100}, ""); rec.Code != http.StatusConflict {
		t.Fatalf("over-return: %d, want 409", rec.Code)
	}

	// FR-CRT-09: a Supervisor (CRT=Write) cannot adjust (route needs Full).
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/crates/adjustments", map[string]any{
		"scope": "store", "id": s1, "assetType": "crate", "adjustType": "damaged", "count": 1, "reason": "broken",
	}, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("supervisor adjust: %d, want 403", rec.Code)
	}
	// Reason is mandatory.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/crates/adjustments", map[string]any{
		"scope": "store", "id": s1, "assetType": "crate", "adjustType": "damaged", "count": 1, "reason": "   ",
	}, ""); rec.Code != http.StatusBadRequest {
		t.Fatalf("adjust without reason: %d, want 400", rec.Code)
	}
	// Admin writes off 1 damaged crate: 7 → 6, audited.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/crates/adjustments", map[string]any{
		"scope": "store", "id": s1, "assetType": "crate", "adjustType": "damaged", "count": 1, "reason": "broken at store",
	}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("admin adjust: %d", rec.Code)
	}
	e.ledgerCheck(t, ledger.CrateStore, s1+"/crate", "6")
	if n := e.auditCount(t, "crate.adjusted", s1); n != 1 {
		t.Fatalf("crate.adjusted audit rows = %d, want 1", n)
	}
	// An adjustment beyond the balance is rejected too.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/crates/adjustments", map[string]any{
		"scope": "store", "id": s1, "assetType": "crate", "adjustType": "damaged", "count": 100, "reason": "x",
	}, ""); rec.Code != http.StatusConflict {
		t.Fatalf("over-adjust: %d, want 409", rec.Code)
	}

	// Dashboard: store side reports outstanding, returned and adjusted apart,
	// per asset type; vendor side shows the crates owed.
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/crates/balances", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("balances: %d %s", rec.Code, rec.Body.String())
	}
	crate := findStoreRow(body, s1, "crate")
	if crate == nil || crate["outstanding"] != "6" || crate["returned"] != "3" || crate["adjusted"] != "1" {
		t.Fatalf("S1 crate row = %v (want outstanding 6 returned 3 adjusted 1)", crate)
	}
	if _, ok := crate["ageDays"].(float64); !ok {
		t.Fatalf("S1 crate row missing ageDays: %v", crate)
	}
	box := findStoreRow(body, s1, "insulated_box")
	if box == nil || box["outstanding"] != "2" {
		t.Fatalf("S1 box row = %v (want outstanding 2)", box)
	}
	var vendorCrates string
	for _, v := range body["vendorSide"].([]any) {
		if m := v.(map[string]any); m["vendorId"] == v1 {
			vendorCrates = m["crates"].(string)
		}
	}
	if vendorCrates != "5" {
		t.Fatalf("vendor V1 crates = %q, want 5", vendorCrates)
	}

	e.assertNoDrift(t)
}

func findStoreRow(body map[string]any, storeID, assetType string) map[string]any {
	for _, s := range body["storeSide"].([]any) {
		m := s.(map[string]any)
		if m["storeId"] == storeID && m["assetType"] == assetType {
			return m
		}
	}
	return nil
}
