package testsuites

import (
	"net/http"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// ADR 0005: confirming a segregation line reserves against packed stock, so a
// store cannot be marked ready for stock that isn't packed. The gap used to
// only surface at dispatch send-off (trip 241).
func TestSegregationConfirmReservesAgainstPackedStock(t *testing.T) {
	e := newEnv(t)
	appleID, _, blinkit := e.seedCatalog(t)
	day := "2026-12-01"

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Reserve Vendor", "type": "mandi", "phone": "9555550088"}, "")
	vendorID := body["id"].(string)
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/channels/"+blinkit+"/stores",
		map[string]any{"storeCode": "JBP-88", "name": "Store 88"}, "")
	if rec.Code != http.StatusCreated {
		t.Fatal("store A create failed")
	}
	storeA := body["id"].(string)
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/channels/"+blinkit+"/stores",
		map[string]any{"storeCode": "JBP-89", "name": "Store 89"}, "")
	storeB := body["id"].(string)

	e.gradedStock(t, appleID, vendorID, day, "100")
	packerID := e.userID(t, rbac.RolePacker)

	// One line to store A for 10 kg; pack it fully so 10 kg lands in the P pool.
	packLineToStore := func(store, target string) string {
		rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/work-orders", map[string]any{
			"fulfilmentDate": day, "assignedUserId": packerID,
			"lines": []map[string]any{
				{"itemId": appleID, "grade": "A", "targetQty": target, "packCount": 1, "channelId": blinkit, "storeId": store},
			},
		}, "")
		if rec.Code != http.StatusCreated {
			t.Fatalf("work order: %d %s", rec.Code, rec.Body.String())
		}
		// Find this store's fresh line and pack it fully.
		rec, body = e.call(t, rbac.RolePacker, http.MethodGet, "/work-orders?date="+day, nil, "")
		var lineID string
		for _, wo := range body["workOrders"].([]any) {
			for _, l := range wo.(map[string]any)["lines"].([]any) {
				lm := l.(map[string]any)
				if lm["status"].(string) != "packed" && lm["storeCode"] != nil {
					lineID = lm["id"].(string)
				}
			}
		}
		if rec, _ := e.call(t, rbac.RolePacker, http.MethodPost, "/work-order-lines/"+lineID+"/packing",
			map[string]any{"inputQty": target, "goodQty": target}, ""); rec.Code != http.StatusCreated {
			t.Fatalf("pack: %d", rec.Code)
		}
		return lineID
	}

	packLineToStore(storeA, "10") // P pool now 10

	// Store A's segregation line confirms fine — 10 packed, nothing reserved.
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodGet, "/segregation?date="+day, nil, "")
	segA := segLineFor(t, body, storeA)
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPatch, "/segregation/lines/"+segA, map[string]any{}, ""); rec.Code != http.StatusOK {
		t.Fatal("confirm A (10 of 10 packed) should succeed")
	}

	// Now pack a second line to store B, but only 3 kg (P pool now 13, of which
	// A already reserves 10). Confirming B for its full packed 3 must succeed
	// (13 − 10 = 3 free). Confirming B for MORE than 3 must 409.
	packLineToStore(storeB, "3")
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodGet, "/segregation?date="+day, nil, "")
	segB := segLineFor(t, body, storeB)

	// Over-ask: 5 when only 3 is unclaimed → 409 naming the free quantity.
	rec, _ = e.call(t, rbac.RoleSupervisor, http.MethodPatch, "/segregation/lines/"+segB,
		map[string]any{"confirmedQty": "5"}, "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("over-confirm should 409, got %d: %s", rec.Code, rec.Body.String())
	}
	// Exact fit: 3 → ok.
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPatch, "/segregation/lines/"+segB,
		map[string]any{"confirmedQty": "3"}, ""); rec.Code != http.StatusOK {
		t.Fatalf("confirm B (3 of 3 unclaimed) should succeed, got %d", rec.Code)
	}

	// Adjusting A DOWN to 6 frees 4; B can now be raised to 7 (13 − 6 = 7).
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPatch, "/segregation/lines/"+segA,
		map[string]any{"confirmedQty": "6"}, ""); rec.Code != http.StatusOK {
		t.Fatal("adjust A down should always succeed")
	}
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPatch, "/segregation/lines/"+segB,
		map[string]any{"confirmedQty": "7"}, ""); rec.Code != http.StatusOK {
		t.Fatalf("B up to 7 after A freed stock should succeed, got %d", rec.Code)
	}

	// Re-confirming B at its own current 7 must not be blocked by its own claim.
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPatch, "/segregation/lines/"+segB,
		map[string]any{"confirmedQty": "7"}, ""); rec.Code != http.StatusOK {
		t.Fatal("re-confirming a line at its own quantity must succeed")
	}
}

// segLineFor returns the segregation line id for a given store in a
// /segregation response.
func segLineFor(t *testing.T, body map[string]any, storeID string) string {
	t.Helper()
	for _, s := range body["stores"].([]any) {
		sm := s.(map[string]any)
		if sm["storeId"].(string) == storeID {
			lines := sm["lines"].([]any)
			if len(lines) == 0 {
				t.Fatalf("store %s has no segregation lines", storeID)
			}
			return lines[0].(map[string]any)["id"].(string)
		}
	}
	t.Fatalf("store %s not in segregation response", storeID)
	return ""
}
