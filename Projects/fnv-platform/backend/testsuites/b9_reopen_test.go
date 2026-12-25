package testsuites

// Reopening a packed line for correction: packing is undone by a compensating
// ledger reversal (append-only), the stock it consumed and output is restored,
// the line returns to 'assigned', and it can be packed again.

import (
	"net/http"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

func TestReopenPackedLineRestoresStockAndRepacks(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)
	day := "2027-07-01"

	// 10 kg of grade-A apple on hand.
	_, vBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Reopen Mandi", "type": "mandi", "phone": "9555593000"}, "")
	e.gradedStock(t, appleID, vBody["id"].(string), day, "10")

	roles := e.roleIDsByName(t)
	packer, _ := e.makeUser(t, "Reopen Packer", roles["Packer"], nil)

	// A work order to pack 6 kg of apple.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/work-orders", map[string]any{
		"fulfilmentDate": day, "assignedUserId": packer,
		"lines":          []map[string]any{{"itemId": appleID, "grade": "A", "targetQty": "6"}},
	}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("create work order: %d %s", rec.Code, rec.Body.String())
	}
	lineID := e.firstWorkOrderLine(t, day)

	// Pack all 6 kg: apple A 10 → 4, apple P 0 → 6.
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/work-order-lines/"+lineID+"/packing",
		map[string]any{"inputQty": "6", "goodQty": "6"}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("pack: %d %s", rec.Code, rec.Body.String())
	}
	if got := e.gradeBalance(t, appleID, "A"); got != "4" {
		t.Fatalf("apple A after packing = %s, want 4", got)
	}
	if got := e.gradeBalance(t, appleID, "P"); got != "6" {
		t.Fatalf("apple P after packing = %s, want 6", got)
	}

	// Reopen the packed line: the reversal restores what packing moved.
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/work-order-lines/"+lineID+"/reopen",
		nil, ""); rec.Code != http.StatusOK {
		t.Fatalf("reopen: %d %s", rec.Code, rec.Body.String())
	}
	if got := e.gradeBalance(t, appleID, "A"); got != "10" {
		t.Errorf("apple A after reopen = %s, want 10 (stock restored)", got)
	}
	if got := e.gradeBalance(t, appleID, "P"); got != "0" {
		t.Errorf("apple P after reopen = %s, want 0 (output undone)", got)
	}

	// The line is editable again — pack it a second time, at a corrected 5 kg.
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/work-order-lines/"+lineID+"/packing",
		map[string]any{"inputQty": "5", "goodQty": "5"}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("re-pack: %d %s", rec.Code, rec.Body.String())
	}
	if got := e.gradeBalance(t, appleID, "A"); got != "5" {
		t.Errorf("apple A after re-packing 5 = %s, want 5", got)
	}
}

// firstWorkOrderLine returns the id of the first line of the day's work orders.
func (e *env) firstWorkOrderLine(t *testing.T, day string) string {
	t.Helper()
	_, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/work-orders?date="+day, nil, "")
	for _, w := range body["workOrders"].([]any) {
		for _, l := range w.(map[string]any)["lines"].([]any) {
			return l.(map[string]any)["id"].(string)
		}
	}
	t.Fatal("no work order line found")
	return ""
}
