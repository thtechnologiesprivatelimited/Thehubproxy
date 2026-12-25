package testsuites

import (
	"net/http"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/ledger"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// TestWorkOrderCancelReleasesReservation covers FR-PCK-03 (TC-PCK-03):
// cancelling a work order releases the unconsumed reservation back to usable
// stock, while the goods already packed keep their attribution in the ledger's
// P bucket. A Packer cannot cancel.
func TestWorkOrderCancelReleasesReservation(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)
	day := "2026-09-01"

	_, vBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "WO Cancel Mandi", "type": "mandi", "phone": "9444400001"}, "")
	vendorID := vBody["id"].(string)
	e.gradedStock(t, appleID, vendorID, day, "100") // grade A = 100

	packerID := e.userID(t, rbac.RolePacker)

	// WO#1 allots 40 kg grade A → reserves 40.
	_, wo1 := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/work-orders", map[string]any{
		"fulfilmentDate": day, "assignedUserId": packerID,
		"lines": []map[string]any{{"itemId": appleID, "grade": "A", "targetQty": "40"}},
	}, "")
	wo1ID := wo1["id"].(string)

	_, woList := e.call(t, rbac.RolePacker, http.MethodGet, "/work-orders?date="+day, nil, "")
	lineID := woList["workOrders"].([]any)[0].(map[string]any)["lines"].([]any)[0].(map[string]any)["id"].(string)

	// Pack 30 of the 40 → line stays in_progress; /A 100→70, /P 0→30; reserved 10.
	if rec, _ := e.call(t, rbac.RolePacker, http.MethodPost, "/work-order-lines/"+lineID+"/packing",
		map[string]any{"inputQty": "30", "goodQty": "30", "wastageQty": "0"}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("packing: %d", rec.Code)
	}
	e.ledgerCheck(t, ledger.StockItem, appleID+"/A", "70")
	e.ledgerCheck(t, ledger.StockItem, appleID+"/P", "30")

	// A fresh 65 kg allotment is blocked: unreserved = 70 − 10 = 60.
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/work-orders", map[string]any{
		"fulfilmentDate": day, "assignedUserId": packerID,
		"lines": []map[string]any{{"itemId": appleID, "grade": "A", "targetQty": "65"}},
	}, ""); rec.Code != http.StatusConflict {
		t.Fatalf("allot 65 before cancel: %d, want 409", rec.Code)
	}

	// A Packer cannot cancel (route needs Full).
	if rec, _ := e.call(t, rbac.RolePacker, http.MethodPost, "/work-orders/"+wo1ID+"/cancel", nil, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("packer cancel: %d, want 403", rec.Code)
	}

	// Supervisor cancels: the 10 kg unconsumed reservation releases.
	rec, body := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/work-orders/"+wo1ID+"/cancel", nil, "")
	if rec.Code != http.StatusOK || body["released"] != "10" {
		t.Fatalf("cancel = %d %v (want 200, released 10)", rec.Code, body)
	}
	// Packed goods are retained.
	e.ledgerCheck(t, ledger.StockItem, appleID+"/P", "30")

	// Now the 65 kg allotment fits (unreserved back to 70).
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/work-orders", map[string]any{
		"fulfilmentDate": day, "assignedUserId": packerID,
		"lines": []map[string]any{{"itemId": appleID, "grade": "A", "targetQty": "65"}},
	}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("allot 65 after cancel: %d, want 201", rec.Code)
	}

	// Cancelling an already-cancelled work order is rejected.
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/work-orders/"+wo1ID+"/cancel", nil, ""); rec.Code != http.StatusConflict {
		t.Fatalf("double cancel: %d, want 409", rec.Code)
	}

	e.assertNoDrift(t)
}
