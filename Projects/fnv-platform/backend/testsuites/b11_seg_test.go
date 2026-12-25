package testsuites

import (
	"net/http"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

func findSegStore(stores []any, storeID string) map[string]any {
	for _, s := range stores {
		m := s.(map[string]any)
		if m["storeId"] == storeID {
			return m
		}
	}
	return nil
}

// TestSegregationSplitAndViewEnrichment covers FR-SEG-01 (the store-wise view
// carries pack counts and label status, TC-SEG-01) and FR-SEG-03 (a line splits
// between stores, TC-SEG-02): the source shrinks, the destination store's line
// grows and returns to pending, and the move is audited.
func TestSegregationSplitAndViewEnrichment(t *testing.T) {
	e := newEnv(t)
	appleID, _, blinkit := e.seedCatalog(t)
	day := "2026-09-10"

	_, vBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Seg Mandi", "type": "mandi", "phone": "9666600001"}, "")
	vendorID := vBody["id"].(string)
	e.gradedStock(t, appleID, vendorID, day, "100")

	_, s1Body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/channels/"+blinkit+"/stores",
		map[string]any{"storeCode": "JBP-A1", "name": "Store A1"}, "")
	s1 := s1Body["id"].(string)
	_, s2Body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/channels/"+blinkit+"/stores",
		map[string]any{"storeCode": "JBP-A2", "name": "Store A2"}, "")
	s2 := s2Body["id"].(string)

	packerID := e.userID(t, rbac.RolePacker)
	e.call(t, rbac.RoleSupervisor, http.MethodPost, "/work-orders", map[string]any{
		"fulfilmentDate": day, "assignedUserId": packerID,
		"lines": []map[string]any{{
			"itemId": appleID, "grade": "A", "targetQty": "40", "packCount": 12,
			"channelId": blinkit, "storeId": s1,
		}},
	}, "")
	_, woList := e.call(t, rbac.RolePacker, http.MethodGet, "/work-orders?date="+day, nil, "")
	woLineID := woList["workOrders"].([]any)[0].(map[string]any)["lines"].([]any)[0].(map[string]any)["id"].(string)

	// Pack fully → the S1 segregation line materializes (packed 40).
	if rec, _ := e.call(t, rbac.RolePacker, http.MethodPost, "/work-order-lines/"+woLineID+"/packing",
		map[string]any{"inputQty": "40", "goodQty": "40", "wastageQty": "0"}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("packing: %d", rec.Code)
	}
	// Print a label so the line's label status is populated.
	if rec, _ := e.call(t, rbac.RolePacker, http.MethodPost, "/work-order-lines/"+woLineID+"/print-jobs",
		map[string]any{}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("print: %d", rec.Code)
	}

	// FR-SEG-01: the store-wise view carries pack count and label status.
	_, seg := e.call(t, rbac.RoleSupervisor, http.MethodGet, "/segregation?date="+day, nil, "")
	s1line := findSegStore(seg["stores"].([]any), s1)["lines"].([]any)[0].(map[string]any)
	if s1line["packedQty"] != "40" || s1line["packCount"].(float64) != 12 || s1line["labelStatus"] != "queued" {
		t.Fatalf("S1 line = %v (want packed 40, packCount 12, labelStatus queued)", s1line)
	}
	segLineID := s1line["id"].(string)

	// FR-SEG-03: split 15 kg from S1 to S2.
	rec, sb := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/segregation/lines/"+segLineID+"/split",
		map[string]any{"toStoreId": s2, "qty": "15"}, "")
	if rec.Code != http.StatusOK || sb["movedQty"] != "15" {
		t.Fatalf("split = %d %v (want 200, moved 15)", rec.Code, sb)
	}

	// The view now shows S1 at 25 and a new pending S2 line at 15.
	_, seg2 := e.call(t, rbac.RoleSupervisor, http.MethodGet, "/segregation?date="+day, nil, "")
	if l := findSegStore(seg2["stores"].([]any), s1)["lines"].([]any)[0].(map[string]any); l["packedQty"] != "25" {
		t.Fatalf("S1 after split = %v (want packed 25)", l)
	}
	s2line := findSegStore(seg2["stores"].([]any), s2)["lines"].([]any)[0].(map[string]any)
	if s2line["packedQty"] != "15" || s2line["status"] != "pending" {
		t.Fatalf("S2 after split = %v (want packed 15, pending)", s2line)
	}
	if n := e.auditCount(t, "segregation.split", segLineID); n != 1 {
		t.Fatalf("segregation.split audit rows = %d, want 1", n)
	}

	// Guards: cannot split to the same store, or beyond the line's quantity.
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/segregation/lines/"+segLineID+"/split",
		map[string]any{"toStoreId": s1, "qty": "5"}, ""); rec.Code != http.StatusBadRequest {
		t.Fatalf("split to same store: %d, want 400", rec.Code)
	}
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/segregation/lines/"+segLineID+"/split",
		map[string]any{"toStoreId": s2, "qty": "100"}, ""); rec.Code != http.StatusBadRequest {
		t.Fatalf("split beyond qty: %d, want 400", rec.Code)
	}
}
