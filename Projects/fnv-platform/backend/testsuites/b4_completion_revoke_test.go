package testsuites

import (
	"net/http"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// A store marked segregation-complete must stop being complete the moment new
// packing lands for it. Otherwise the new line arrives pending, dispatch (which
// loads only confirmed lines) leaves it behind, and the store still shows a
// green Complete — packed produce silently stranded in the building.
func TestNewPackingRevokesStoreCompletion(t *testing.T) {
	e := newEnv(t)
	appleID, _, blinkit := e.seedCatalog(t)
	day := "2026-11-01"

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Revoke Vendor", "type": "mandi", "phone": "9555550077"}, "")
	vendorID := body["id"].(string)
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/channels/"+blinkit+"/stores",
		map[string]any{"storeCode": "JBP-77", "name": "Store 77"}, "")
	if rec.Code != http.StatusCreated {
		t.Fatal("store create failed")
	}
	storeID := body["id"].(string)

	e.gradedStock(t, appleID, vendorID, day, "100")
	packerID := e.userID(t, rbac.RolePacker)

	// Two lines for the SAME store — pack the first now, the second later.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/work-orders", map[string]any{
		"fulfilmentDate": day, "assignedUserId": packerID,
		"lines": []map[string]any{
			{"itemId": appleID, "grade": "A", "targetQty": "10", "packCount": 1, "channelId": blinkit, "storeId": storeID},
			{"itemId": appleID, "grade": "A", "targetQty": "5", "packCount": 1, "channelId": blinkit, "storeId": storeID},
		},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("work order: %d %s", rec.Code, rec.Body.String())
	}
	rec, body = e.call(t, rbac.RolePacker, http.MethodGet, "/work-orders?date="+day, nil, "")
	woLines := body["workOrders"].([]any)[0].(map[string]any)["lines"].([]any)
	// Pick by target, not array position: the response does not promise an
	// order, and keying off the slice index flakes when the UUIDs sort the
	// other way. lineA is the 10 kg line packed first, lineB the 5 kg line
	// packed after completion.
	var lineA, lineB string
	for _, l := range woLines {
		lm := l.(map[string]any)
		if lm["targetQty"].(string) == "10" {
			lineA = lm["id"].(string)
		} else {
			lineB = lm["id"].(string)
		}
	}
	if lineA == "" || lineB == "" {
		t.Fatalf("could not identify both lines: %v", woLines)
	}

	// Pack the first line fully → it materialises a segregation line.
	if rec, _ := e.call(t, rbac.RolePacker, http.MethodPost, "/work-order-lines/"+lineA+"/packing",
		map[string]any{"inputQty": "10", "goodQty": "10"}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("pack line A: %d", rec.Code)
	}

	// Confirm it and complete the store.
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodGet, "/segregation?date="+day, nil, "")
	segLineA := body["stores"].([]any)[0].(map[string]any)["lines"].([]any)[0].(map[string]any)["id"].(string)
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPatch, "/segregation/lines/"+segLineA,
		map[string]any{}, ""); rec.Code != http.StatusOK {
		t.Fatal("confirm line A failed")
	}
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/segregation/stores/"+storeID+"/complete",
		map[string]any{"date": day}, ""); rec.Code != http.StatusOK {
		t.Fatal("complete failed")
	}

	// Sanity: the store now reads complete.
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodGet, "/segregation?date="+day, nil, "")
	if !body["stores"].([]any)[0].(map[string]any)["complete"].(bool) {
		t.Fatal("store should be complete after confirming its only line")
	}

	// Now pack the SECOND line. This is the regression: it lands pending, and
	// the completion must be revoked.
	if rec, _ := e.call(t, rbac.RolePacker, http.MethodPost, "/work-order-lines/"+lineB+"/packing",
		map[string]any{"inputQty": "5", "goodQty": "5"}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("pack line B: %d", rec.Code)
	}

	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodGet, "/segregation?date="+day, nil, "")
	store := body["stores"].([]any)[0].(map[string]any)
	if store["complete"].(bool) {
		t.Fatal("store still shows complete after new packing — the new line would never ship")
	}
	// And the new pending line is there to be confirmed.
	pending := 0
	for _, l := range store["lines"].([]any) {
		if l.(map[string]any)["status"].(string) == "pending" {
			pending++
		}
	}
	if pending != 1 {
		t.Fatalf("want exactly the one new pending line, got %d", pending)
	}
}
