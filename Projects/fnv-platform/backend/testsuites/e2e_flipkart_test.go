package testsuites

import (
	"net/http"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// TestE2E02FlipkartInvoiceDay assembles test-plan scenario E2E-02: a Flipkart
// day with EAN code matching (one via alias), a grade-B lot billed at 50%,
// EAN-13 labels, and the invoice issued with a sequential number against the
// uploaded PO.
func TestE2E02FlipkartInvoiceDay(t *testing.T) {
	e := newEnv(t)
	flipkart := e.channelID(t, "FLIPKART")
	day := "2026-07-28"

	// Item with a VALID EAN on Flipkart plus an alias code.
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "GRP", "nameEn": "Grapes", "nameHi": "angoor", "aliases": "GRP-ALIAS",
	}, "")
	grapeID := body["id"].(string)
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items/"+grapeID+"/channel-links",
		map[string]any{"channelId": flipkart, "channelCode": "4006381333931"}, ""); rec.Code != http.StatusCreated {
		t.Fatal("EAN link failed")
	}

	// Flipkart PO import: one row matched by EAN, one by alias (FR-IND-04).
	rec, body = e.importIndent(t, flipkart, day, "", false, [][]any{
		indentHeader,
		{"FLP-01", "4006381333931", "Grapes", 20, "kg", 50},
		{"FLP-01", "GRP-ALIAS", "Grapes", 10, "kg", 50},
	})
	if rec.Code != http.StatusCreated {
		t.Fatal("flipkart import failed")
	}
	if s := body["summary"].(map[string]any); s["matched"].(float64) != 2 || s["quarantined"].(float64) != 0 {
		t.Fatalf("EAN/alias matching: %v", s)
	}
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/channels/"+flipkart+"/stores", nil, "")
	storeID := body["stores"].([]any)[0].(map[string]any)["id"].(string)

	// Stock and grade: one lot 20 A, one lot 10 B (TC-GRD-02 shape).
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "FLP Vendor", "type": "farm", "phone": "9555550200"}, "")
	vendorID := body["id"].(string)
	for _, lot := range []struct{ qty, a, b string }{{"20", "20", "0"}, {"10", "0", "10"}} {
		rec, body = e.call(t, rbac.RoleSupervisor, http.MethodPost, "/stock-ins", map[string]any{
			"fulfilmentDate": day, "vendorId": vendorID, "itemId": grapeID, "netQty": lot.qty, "rate": "35",
		}, "")
		siID := body["id"].(string)
		e.gateForTest(t, siID)
		if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/stock-ins/"+siID+"/confirm", nil, ""); rec.Code != http.StatusOK {
			t.Fatal("confirm failed")
		}
		if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/gradings", map[string]any{
			"stockInId": siID, "gradeA": lot.a, "gradeB": lot.b, "reject": "0",
		}, ""); rec.Code != http.StatusCreated {
			t.Fatal("grading failed")
		}
	}

	// Work order (A 20 + B 10), pack fully, EAN-13 label, segregate, dispatch.
	packerID := e.userID(t, rbac.RolePacker)
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/work-orders", map[string]any{
		"fulfilmentDate": day, "assignedUserId": packerID,
		"lines": []map[string]any{
			{"itemId": grapeID, "grade": "A", "targetQty": "20", "packCount": 4, "channelId": flipkart, "storeId": storeID},
			{"itemId": grapeID, "grade": "B", "targetQty": "10", "packCount": 2, "channelId": flipkart, "storeId": storeID},
		},
	}, ""); rec.Code != http.StatusCreated {
		t.Fatal("WO failed")
	}
	rec, body = e.call(t, rbac.RolePacker, http.MethodGet, "/work-orders?date="+day, nil, "")
	for _, l := range body["workOrders"].([]any)[0].(map[string]any)["lines"].([]any) {
		m := l.(map[string]any)
		if rec, _ := e.call(t, rbac.RolePacker, http.MethodPost, "/work-order-lines/"+m["id"].(string)+"/packing",
			map[string]any{"inputQty": m["targetQty"].(string), "goodQty": m["targetQty"].(string)}, ""); rec.Code != http.StatusCreated {
			t.Fatal("packing failed")
		}
		// The Flipkart label uses EAN-13 (FR-BAR-02, TC-BAR-02).
		rec, label := e.call(t, rbac.RolePacker, http.MethodGet, "/work-order-lines/"+m["id"].(string)+"/label", nil, "")
		if rec.Code != http.StatusOK || label["symbology"] != "EAN13" {
			t.Fatalf("label = %v, want EAN13", label)
		}
	}
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodGet, "/segregation?date="+day, nil, "")
	for _, l := range body["stores"].([]any)[0].(map[string]any)["lines"].([]any) {
		if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPatch,
			"/segregation/lines/"+l.(map[string]any)["id"].(string), map[string]any{}, ""); rec.Code != http.StatusOK {
			t.Fatal("seg confirm failed")
		}
	}
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/segregation/stores/"+storeID+"/complete",
		map[string]any{"date": day}, ""); rec.Code != http.StatusOK {
		t.Fatal("seg complete failed")
	}
	driverID := e.userID(t, rbac.RoleDriver)
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/drivers", map[string]any{
		"userId": driverID, "licenseNumber": "MP20-FLP", "licenseExpiry": "2027-06-30",
	}, ""); rec.Code != http.StatusOK {
		t.Fatal("driver failed")
	}
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodPost, "/dispatches", map[string]any{
		"fulfilmentDate": day, "driverUserId": driverID, "vehicleNumber": "MP20 FL 2", "gate": "Gate 1",
		"stores": []map[string]any{{"storeId": storeID, "crates": 3}},
	}, "")
	dispatchID := body["id"].(string)
	e.clearTripForDeparture(t, dispatchID)
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/dispatches/"+dispatchID+"/confirm", nil, ""); rec.Code != http.StatusOK {
		t.Fatal("dispatch confirm failed")
	}
	rec, body = e.call(t, rbac.RoleDriver, http.MethodGet, "/dispatches/"+dispatchID+"/trip", nil, "")
	recLines := []map[string]any{}
	for _, l := range body["lines"].([]any) {
		m := l.(map[string]any)
		recLines = append(recLines, map[string]any{"dispatchLineId": m["id"], "acceptedQty": m["qty"]})
	}
	if rec, _ := e.call(t, rbac.RoleDriver, http.MethodPost, "/dispatches/"+dispatchID+"/receivings",
		map[string]any{"storeId": storeID, "lines": recLines}, ""); rec.Code != http.StatusCreated {
		t.Fatal("receiving failed")
	}

	// Invoice: A 20 × 50 = 1000, B 10 × 25 = 250 → 1250; issued sequentially.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/pos?date="+day, nil, "")
	poID := body["pos"].([]any)[0].(map[string]any)["id"].(string)
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/invoices/from-po/"+poID, nil, "")
	if rec.Code != http.StatusCreated || body["grandTotal"].(string) != "1250" {
		t.Fatalf("invoice: %d %v (want 1250 with grade-B at 50%%)", rec.Code, body)
	}
	invoiceID := body["id"].(string)
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/invoices/"+invoiceID+"/issue", nil, "")
	if rec.Code != http.StatusOK || body["number"].(string) != "FY26-27/INV-000001" {
		t.Fatalf("issue: %v", body)
	}
}
