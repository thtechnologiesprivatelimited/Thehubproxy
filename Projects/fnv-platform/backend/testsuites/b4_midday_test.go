package testsuites

import (
	"net/http"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/modules/bar"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

func (e *env) userID(t *testing.T, role string) string {
	t.Helper()
	rec, body := e.call(t, role, http.MethodGet, "/me", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("/me as %s: %d", role, rec.Code)
	}
	return body["user"].(map[string]any)["id"].(string)
}

// gradedStock stocks in and grades qty of the item so grade-A stock exists.
func (e *env) gradedStock(t *testing.T, itemID, vendorID, day, qty string) {
	t.Helper()
	rec, body := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/stock-ins", map[string]any{
		"fulfilmentDate": day, "vendorId": vendorID, "itemId": itemID, "netQty": qty, "rate": "30",
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("stock-in: %d %s", rec.Code, rec.Body.String())
	}
	stockInID := body["id"].(string)
	e.gateForTest(t, stockInID)
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/stock-ins/"+stockInID+"/confirm", nil, ""); rec.Code != http.StatusOK {
		t.Fatal("confirm failed")
	}
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/gradings", map[string]any{
		"stockInId": stockInID, "gradeA": qty, "gradeB": "0", "reject": "0",
	}, ""); rec.Code != http.StatusCreated {
		t.Fatal("grading failed")
	}
}

func TestWorkOrderPackingSegregationCycle(t *testing.T) {
	e := newEnv(t)
	appleID, _, blinkit := e.seedCatalog(t)
	day := "2026-07-24"

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "WO Vendor", "type": "mandi", "phone": "9555550003"}, "")
	vendorID := body["id"].(string)
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/channels/"+blinkit+"/stores",
		map[string]any{"storeCode": "JBP-09", "name": "Store Nine"}, "")
	if rec.Code != http.StatusCreated {
		t.Fatal("store create failed")
	}
	storeID := body["id"].(string)

	e.gradedStock(t, appleID, vendorID, day, "100")
	packerID := e.userID(t, rbac.RolePacker)
	supervisorID := e.userID(t, rbac.RoleSupervisor)

	// Over-allotment beyond unreserved grade stock is rejected (FR-PCK-03).
	rec, _ = e.call(t, rbac.RoleAdmin, http.MethodPost, "/work-orders", map[string]any{
		"fulfilmentDate": day, "assignedUserId": packerID,
		"lines": []map[string]any{{"itemId": appleID, "grade": "A", "targetQty": "150"}},
	}, "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("over-allotment accepted: %d", rec.Code)
	}

	// Allot 60 kg grade A to the packer, 12 packs, for the Blinkit store.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/work-orders", map[string]any{
		"fulfilmentDate": day, "assignedUserId": packerID,
		"lines": []map[string]any{{
			"itemId": appleID, "grade": "A", "targetQty": "60", "packCount": 12,
			"channelId": blinkit, "storeId": storeID,
		}},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("work order: %d %s", rec.Code, rec.Body.String())
	}

	// Reservation shrinks usable stock: 100 − 60 = 40 in the next plan.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/indents/manual", map[string]any{
		"channelId": blinkit, "fulfilmentDate": day,
		"lines": []map[string]any{{"storeCode": "JBP-09", "itemId": appleID, "qty": "100", "uom": "kg"}},
	}, ""); rec.Code != http.StatusCreated {
		t.Fatal("indent failed")
	}
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/purchase-plans/generate?date="+day, nil, ""); rec.Code != http.StatusOK {
		t.Fatal("plan failed")
	}
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/purchase-plans/"+day, nil, "")
	inputs := body["lines"].([]any)[0].(map[string]any)["inputs"].(map[string]any)
	if inputs["usableStock"] != "40" {
		t.Fatalf("usable with reservation = %v, want 40", inputs["usableStock"])
	}

	// A second work order for another user: the packer must not see it, and
	// must not be able to pack against it (FR-PCK-11 via write_own).
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/work-orders", map[string]any{
		"fulfilmentDate": day, "assignedUserId": supervisorID,
		"lines": []map[string]any{{"itemId": appleID, "grade": "A", "targetQty": "10"}},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatal("second WO failed")
	}

	rec, body = e.call(t, rbac.RolePacker, http.MethodGet, "/work-orders?date="+day, nil, "")
	packerWOs := body["workOrders"].([]any)
	if len(packerWOs) != 1 {
		t.Fatalf("packer sees %d work orders, want only their own 1", len(packerWOs))
	}
	myLine := packerWOs[0].(map[string]any)["lines"].([]any)[0].(map[string]any)["id"].(string)

	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodGet, "/work-orders?date="+day, nil, "")
	var foreignLine string
	for _, wo := range body["workOrders"].([]any) {
		m := wo.(map[string]any)
		if m["assignedUserId"].(string) == supervisorID {
			foreignLine = m["lines"].([]any)[0].(map[string]any)["id"].(string)
		}
	}
	if rec, _ := e.call(t, rbac.RolePacker, http.MethodPost, "/work-order-lines/"+foreignLine+"/packing",
		map[string]any{"inputQty": "5", "goodQty": "5"}, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("packer packed a foreign line: %d", rec.Code)
	}

	// Packing math: 25 in must equal good+waste+shortage (FR-PCK-04/06).
	rec, _ = e.call(t, rbac.RolePacker, http.MethodPost, "/work-order-lines/"+myLine+"/packing",
		map[string]any{"inputQty": "25", "goodQty": "20", "wastageQty": "2", "shortageReasonCode": "miscount", "shortageQty": "2", "reasonCode": "damaged"}, "")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("bad sum accepted: %d", rec.Code)
	}
	rec, _ = e.call(t, rbac.RolePacker, http.MethodPost, "/work-order-lines/"+myLine+"/packing",
		map[string]any{"inputQty": "25", "goodQty": "20", "wastageQty": "3", "shortageReasonCode": "miscount", "shortageQty": "2", "reasonCode": "damaged"}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("valid packing rejected: %d %s", rec.Code, rec.Body.String())
	}
	// Finish the line: 35 more, all good → packed; stock A 40, packed P 55.
	rec, body = e.call(t, rbac.RolePacker, http.MethodPost, "/work-order-lines/"+myLine+"/packing",
		map[string]any{"inputQty": "35", "goodQty": "35"}, "")
	if rec.Code != http.StatusCreated || body["lineStatus"] != "packed" {
		t.Fatalf("final packing: %d %v", rec.Code, body)
	}
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodGet, "/stock/current", nil, "")
	grades := body["stock"].([]any)[0].(map[string]any)["byGrade"].(map[string]any)
	if grades["A"] != "40" || grades["P"] != "55" {
		t.Fatalf("stock after packing = %v, want A 40 / P 55", grades)
	}

	// Segregation: line materialized with delta vs the store PO (55 − 100).
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodGet, "/segregation?date="+day, nil, "")
	stores := body["stores"].([]any)
	if len(stores) != 1 {
		t.Fatalf("segregation stores = %d", len(stores))
	}
	segStore := stores[0].(map[string]any)
	segLine := segStore["lines"].([]any)[0].(map[string]any)
	if segLine["packedQty"].(string) != "55" || segLine["delta"].(string) != "-45" {
		t.Fatalf("segregation line = %v", segLine)
	}

	// Completion gate: blocked while unconfirmed, then confirm and complete.
	rec, _ = e.call(t, rbac.RoleSupervisor, http.MethodPost, "/segregation/stores/"+storeID+"/complete",
		map[string]any{"date": day}, "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("completion with pending lines: %d", rec.Code)
	}
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPatch, "/segregation/lines/"+segLine["id"].(string),
		map[string]any{}, ""); rec.Code != http.StatusOK {
		t.Fatal("confirm line failed")
	}
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/segregation/stores/"+storeID+"/complete",
		map[string]any{"date": day}, ""); rec.Code != http.StatusOK {
		t.Fatal("completion failed")
	}

	// Label payload: Blinkit code is not an EAN → Code128; pack count drives
	// the default label count (FR-BAR-02/04); print job + audited reprint.
	rec, body = e.call(t, rbac.RolePacker, http.MethodGet, "/work-order-lines/"+myLine+"/label", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("label: %d %s", rec.Code, rec.Body.String())
	}
	if body["symbology"] != "Code128" || body["channelCode"] != "BLK-APL" ||
		body["storeCode"] != "JBP-09" || body["defaultCount"].(float64) != 12 {
		t.Fatalf("label payload = %v", body)
	}
	rec, body = e.call(t, rbac.RolePacker, http.MethodPost, "/work-order-lines/"+myLine+"/print-jobs",
		map[string]any{}, "")
	if rec.Code != http.StatusCreated || body["count"].(float64) != 12 {
		t.Fatalf("print job: %d %v", rec.Code, body)
	}
	jobID := body["id"].(string)
	if rec, _ := e.call(t, rbac.RolePacker, http.MethodPost, "/work-order-lines/"+myLine+"/print-jobs",
		map[string]any{"count": 3, "reprintOfId": jobID}, ""); rec.Code != http.StatusCreated {
		t.Fatal("reprint failed")
	}
}

func TestLabelBlockedWithoutChannelLink(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)
	flipkart := e.channelID(t, "FLIPKART")
	day := "2026-07-24"

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Link Vendor", "type": "mandi", "phone": "9555550004"}, "")
	vendorID := body["id"].(string)
	e.gradedStock(t, appleID, vendorID, day, "20")

	// Work order on FLIPKART — but apple has no Flipkart link in this suite
	// (seedCatalog links Blinkit only for APL... it links both? It links
	// BLK-APL and BLK-BNS to Blinkit only). Label must be blocked (FR-BAR-09).
	packerID := e.userID(t, rbac.RolePacker)
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/work-orders", map[string]any{
		"fulfilmentDate": day, "assignedUserId": packerID,
		"lines": []map[string]any{{"itemId": appleID, "grade": "A", "targetQty": "10", "channelId": flipkart}},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("WO: %d %s", rec.Code, rec.Body.String())
	}
	lineID := body["id"].(string)
	_ = lineID
	rec, body = e.call(t, rbac.RolePacker, http.MethodGet, "/work-orders?date="+day, nil, "")
	line := body["workOrders"].([]any)[0].(map[string]any)["lines"].([]any)[0].(map[string]any)["id"].(string)
	rec, _ = e.call(t, rbac.RolePacker, http.MethodGet, "/work-order-lines/"+line+"/label", nil, "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("label without channel link: %d, want 409", rec.Code)
	}
}

func TestEAN13Rule(t *testing.T) {
	// FR-BAR-02: valid EAN-13 → EAN13; wrong check digit or non-digits → Code128.
	valid := []string{"4006381333931", "1234567890128"}
	for _, code := range valid {
		if !bar.ValidEAN13(code) || bar.Symbology(code) != "EAN13" {
			t.Fatalf("%s should be a valid EAN-13", code)
		}
	}
	invalid := []string{"4006381333930", "BLK-APL", "400638133393", "40063813339311", "400638133393a"}
	for _, code := range invalid {
		if bar.ValidEAN13(code) || bar.Symbology(code) != "Code128" {
			t.Fatalf("%s should fall back to Code128", code)
		}
	}
}
