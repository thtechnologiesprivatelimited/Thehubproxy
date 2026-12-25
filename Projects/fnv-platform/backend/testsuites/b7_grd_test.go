package testsuites

import (
	"net/http"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/ledger"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// TestLearnedWastageIncludesPacking covers FR-GRD-06 (TC-GRD-05): the learned
// wastage % is the daily ratio 100·(1 − grading_yield × packing_yield), so a
// day with grading yield 0.9 AND packing yield 0.9 learns 100·(1 − 0.81) = 19 —
// not the 10 that a grading-only computation would produce. This is the guard
// that packing losses are folded into the learned percentage.
func TestLearnedWastageIncludesPacking(t *testing.T) {
	e := newEnv(t)
	appleID, _, blinkit := e.seedCatalog(t)
	day := "2026-08-30"

	_, vBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Learn Mandi", "type": "mandi", "phone": "9222200001"}, "")
	vendorID := vBody["id"].(string)

	// Stock-in 100 kg, grade A 90 / reject 10 → grading yield 0.9 (reject needs a video).
	stockInID := e.stockInConfirm(t, appleID, vendorID, day, "100", "30")
	videoID := e.uploadMedia(t, rbac.RoleSupervisor, "wastage_video", []byte("fake-mp4"))
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/gradings", map[string]any{
		"stockInId": stockInID, "gradeA": "90", "gradeB": "0", "reject": "10", "videoMediaId": videoID,
	}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("grading: %d", rec.Code)
	}

	// Pack the 90 kg of grade A: input 90, good 81 → packing yield 0.9.
	packerID := e.userID(t, rbac.RolePacker)
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/work-orders", map[string]any{
		"fulfilmentDate": day, "assignedUserId": packerID,
		"lines": []map[string]any{{"itemId": appleID, "grade": "A", "targetQty": "90", "channelId": blinkit}},
	}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("work order: %d %s", rec.Code, rec.Body.String())
	}
	_, woBody := e.call(t, rbac.RolePacker, http.MethodGet, "/work-orders?date="+day, nil, "")
	lineID := woBody["workOrders"].([]any)[0].(map[string]any)["lines"].([]any)[0].(map[string]any)["id"].(string)
	if rec, _ := e.call(t, rbac.RolePacker, http.MethodPost, "/work-order-lines/"+lineID+"/packing",
		map[string]any{"inputQty": "90", "goodQty": "81", "wastageQty": "9", "reasonCode": "bruised"}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("packing: %d", rec.Code)
	}

	// Run the learning job, then read the learned %.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/jobs/wastage-learn", nil, ""); rec.Code != http.StatusOK {
		t.Fatalf("wastage-learn: %d", rec.Code)
	}
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/items/"+appleID+"/wastage-learning", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("wastage-learning: %d", rec.Code)
	}
	if body["learnedPct"] != "19" {
		t.Fatalf("learnedPct = %v, want 19 (grading 0.9 × packing 0.9); a grading-only value would be 10", body["learnedPct"])
	}
}

// TestGradingCorrectionZeroDrift covers FR-GRD-08 (TC-GRD-07): a same-day
// correction posts compensating reversal entries referencing the corrected
// record (no entry mutated or deleted), the audit trail records it, the stock
// ledger reconciles from raw entries, and a Packer (no GRD permission) is
// blocked.
func TestGradingCorrectionZeroDrift(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)
	day := "2026-08-31"

	_, vBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Correct Grade Mandi", "type": "mandi", "phone": "9222200002"}, "")
	vendorID := vBody["id"].(string)

	stockInID := e.stockInConfirm(t, appleID, vendorID, day, "100", "30")
	videoID := e.uploadMedia(t, rbac.RoleSupervisor, "wastage_video", []byte("fake-mp4"))

	// Original grading: A 70, B 20, reject 10.
	rec, gBody := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/gradings", map[string]any{
		"stockInId": stockInID, "gradeA": "70", "gradeB": "20", "reject": "10", "videoMediaId": videoID,
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("grading: %d %s", rec.Code, rec.Body.String())
	}
	gradingID := gBody["id"].(string)
	e.ledgerCheck(t, ledger.StockItem, appleID+"/A", "70")
	e.ledgerCheck(t, ledger.StockItem, appleID+"/B", "20")

	// A Packer (no GRD permission) cannot correct.
	if rec, _ := e.call(t, rbac.RolePacker, http.MethodPost, "/gradings/"+gradingID+"/correct", map[string]any{
		"gradeA": "70", "gradeB": "15", "reject": "15", "videoMediaId": videoID,
	}, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("packer correction: %d, want 403", rec.Code)
	}

	// Supervisor corrects same-day: B 20 → 15, reject 10 → 15 (sum stays 100).
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/gradings/"+gradingID+"/correct", map[string]any{
		"gradeA": "70", "gradeB": "15", "reject": "15", "videoMediaId": videoID,
	}, ""); rec.Code != http.StatusOK {
		t.Fatalf("supervisor correction: %d", rec.Code)
	}

	// Ledger reflects the corrected split, reconciled from raw entries: A 70,
	// B 15. Grading now inspects the received grade-A stock and downgrades from
	// it, so the ungraded (U) bucket is never touched or created.
	e.ledgerCheck(t, ledger.StockItem, appleID+"/A", "70")
	e.ledgerCheck(t, ledger.StockItem, appleID+"/B", "15")
	if e.ledgerAccountExists(t, "stock_item", appleID+"/U") {
		t.Error("grading should no longer touch the ungraded (U) bucket")
	}

	if n := e.auditCount(t, "grading.corrected", gradingID); n != 1 {
		t.Fatalf("grading.corrected audit rows = %d, want 1", n)
	}

	// Whole-ledger zero-drift after the correction.
	e.assertNoDrift(t)
}
