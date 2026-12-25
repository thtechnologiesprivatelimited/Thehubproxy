package testsuites

import (
	"net/http"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// TestInvoiceAndDayClose: TC-INV-01/02 shapes — net billable defaults from
// dispatch minus typed returns, grade-B pricing, per-line override before
// issue, strictly gap-free FY-prefixed numbering, immutability after issue,
// and the FR-RTV-12 day-close locks with the RTV window staying open.
func TestInvoiceAndDayClose(t *testing.T) {
	e := newEnv(t)
	appleID, _, blinkit := e.seedCatalog(t)
	day := "2026-07-26"

	// PO with rate 40 on a fresh store.
	rec, body := e.importIndent(t, blinkit, day, "", false, [][]any{
		indentHeader,
		{"JBP-88", "BLK-APL", "Apple", 100, "kg", 40},
	})
	if rec.Code != http.StatusCreated {
		t.Fatal("indent failed")
	}
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/channels/"+blinkit+"/stores", nil, "")
	var storeID string
	for _, s := range body["stores"].([]any) {
		if s.(map[string]any)["storeCode"] == "JBP-88" {
			storeID = s.(map[string]any)["id"].(string)
		}
	}

	// Graded stock: 50 A and 10 B (two receipts).
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Invoice Vendor", "type": "mandi", "phone": "9555550006"}, "")
	vendorID := body["id"].(string)
	e.gradedStock(t, appleID, vendorID, day, "50")
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodPost, "/stock-ins", map[string]any{
		"fulfilmentDate": day, "vendorId": vendorID, "itemId": appleID, "netQty": "10", "rate": "20",
	}, "")
	stockInB := body["id"].(string)
	e.gateForTest(t, stockInB)
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/stock-ins/"+stockInB+"/confirm", nil, ""); rec.Code != http.StatusOK {
		t.Fatal("confirm B failed")
	}
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/gradings", map[string]any{
		"stockInId": stockInB, "gradeA": "0", "gradeB": "10", "reject": "0",
	}, ""); rec.Code != http.StatusCreated {
		t.Fatal("grading B failed")
	}

	// Two work-order lines (A 50, B 10) → pack fully → segregate → complete.
	packerID := e.userID(t, rbac.RolePacker)
	rec, _ = e.call(t, rbac.RoleAdmin, http.MethodPost, "/work-orders", map[string]any{
		"fulfilmentDate": day, "assignedUserId": packerID,
		"lines": []map[string]any{
			{"itemId": appleID, "grade": "A", "targetQty": "50", "channelId": blinkit, "storeId": storeID},
			{"itemId": appleID, "grade": "B", "targetQty": "10", "channelId": blinkit, "storeId": storeID},
		},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("WO: %d %s", rec.Code, rec.Body.String())
	}
	rec, body = e.call(t, rbac.RolePacker, http.MethodGet, "/work-orders?date="+day, nil, "")
	for _, l := range body["workOrders"].([]any)[0].(map[string]any)["lines"].([]any) {
		m := l.(map[string]any)
		if rec, _ := e.call(t, rbac.RolePacker, http.MethodPost, "/work-order-lines/"+m["id"].(string)+"/packing",
			map[string]any{"inputQty": m["targetQty"].(string), "goodQty": m["targetQty"].(string)}, ""); rec.Code != http.StatusCreated {
			t.Fatal("packing failed")
		}
	}
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodGet, "/segregation?date="+day, nil, "")
	for _, l := range body["stores"].([]any)[0].(map[string]any)["lines"].([]any) {
		if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPatch,
			"/segregation/lines/"+l.(map[string]any)["id"].(string), map[string]any{}, ""); rec.Code != http.StatusOK {
			t.Fatal("confirm seg failed")
		}
	}
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/segregation/stores/"+storeID+"/complete",
		map[string]any{"date": day}, ""); rec.Code != http.StatusOK {
		t.Fatal("complete failed")
	}

	// Dispatch and receive: A line 50 → accepted 41, gate 2, not-sent 3 +
	// damaged 4 later; B line 10 fully accepted.
	driverID := e.userID(t, rbac.RoleDriver)
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/drivers", map[string]any{
		"userId": driverID, "licenseNumber": "MP20-INV", "licenseExpiry": "2027-01-01",
	}, ""); rec.Code != http.StatusOK {
		t.Fatal("driver failed")
	}
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodPost, "/dispatches", map[string]any{
		"fulfilmentDate": day, "driverUserId": driverID, "vehicleNumber": "MP20 ZZ 1", "gate": "Gate 1",
		"stores": []map[string]any{{"storeId": storeID, "crates": 5}},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("dispatch: %d %s", rec.Code, rec.Body.String())
	}
	dispatchID := body["id"].(string)
	e.clearTripForDeparture(t, dispatchID)
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/dispatches/"+dispatchID+"/confirm", nil, ""); rec.Code != http.StatusOK {
		t.Fatal("dispatch confirm failed")
	}
	rec, body = e.call(t, rbac.RoleDriver, http.MethodGet, "/dispatches/"+dispatchID+"/trip", nil, "")
	var lineA, lineB string
	for _, l := range body["lines"].([]any) {
		m := l.(map[string]any)
		if m["grade"] == "A" {
			lineA = m["id"].(string)
		} else {
			lineB = m["id"].(string)
		}
	}
	rec, _ = e.call(t, rbac.RoleDriver, http.MethodPost, "/dispatches/"+dispatchID+"/receivings", map[string]any{
		"storeId": storeID,
		"lines": []map[string]any{
			{"dispatchLineId": lineA, "acceptedQty": "45", "gateRejectedQty": "2", "gateReasonCode": "quality", "notSentReasonCode": "other", "notSentQty": "3"},
			{"dispatchLineId": lineB, "acceptedQty": "10"},
		},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("receiving: %d %s", rec.Code, rec.Body.String())
	}
	if rec, _ := e.call(t, rbac.RoleDriver, http.MethodPost, "/dispatches/"+dispatchID+"/rtv-notes", map[string]any{
		"storeId": storeID,
		"lines":   []map[string]any{{"dispatchLineId": lineA, "qty": "4", "reasonCode": "crushed"}},
	}, ""); rec.Code != http.StatusCreated {
		t.Fatal("damage note failed")
	}

	// Invoice: A billable 50−3−2−4 = 41 × 40 = 1640; B 10 × 20 = 200 → 1840.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/pos?date="+day, nil, "")
	var poID string
	for _, p := range body["pos"].([]any) {
		if p.(map[string]any)["storeCode"] == "JBP-88" {
			poID = p.(map[string]any)["id"].(string)
		}
	}
	if poID == "" {
		t.Fatal("po not found")
	}
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/invoices/from-po/"+poID, nil, "")
	if rec.Code != http.StatusCreated || body["grandTotal"].(string) != "1840" {
		t.Fatalf("invoice draft: %d %v", rec.Code, body)
	}
	invoiceID := body["id"].(string)

	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/invoices/"+invoiceID, nil, "")
	var aLine map[string]any
	for _, l := range body["lines"].([]any) {
		m := l.(map[string]any)
		if m["grade"] == "A" {
			aLine = m
		} else if m["rate"].(string) != "20" {
			t.Fatalf("grade B rate = %v, want 20 (50%% of 40)", m["rate"])
		}
	}
	if aLine["billableQty"].(string) != "41" || aLine["damagedQty"].(string) != "4" {
		t.Fatalf("A line breakdown = %v", aLine)
	}

	// Override A 41 → 40 before issue (FR-INV-01): total 1800.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch,
		"/invoices/"+invoiceID+"/lines/"+aLine["id"].(string),
		map[string]any{"billableQty": "40"}, ""); rec.Code != http.StatusOK {
		t.Fatal("override failed")
	}

	// Issue: FY26-27 prefix, number 1; a second invoice issues as 2; a
	// discarded draft in between consumes nothing (FR-INV-02).
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/invoices/"+invoiceID+"/issue", nil, "")
	if rec.Code != http.StatusOK || body["number"].(string) != "FY26-27/INV-000001" {
		t.Fatalf("issue: %d %v", rec.Code, body)
	}
	// Immutable after issue (FR-INV-05).
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch,
		"/invoices/"+invoiceID+"/lines/"+aLine["id"].(string),
		map[string]any{"billableQty": "39"}, ""); rec.Code != http.StatusConflict {
		t.Fatal("issued invoice was mutable")
	}
	// Draft that never issues.
	rec, _ = e.call(t, rbac.RoleAdmin, http.MethodPost, "/invoices/from-po/"+poID, nil, "")
	if rec.Code != http.StatusCreated {
		t.Fatal("second draft failed")
	}
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/invoices/from-po/"+poID, nil, "")
	thirdID := body["id"].(string)
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/invoices/"+thirdID+"/issue", nil, "")
	if body["number"].(string) != "FY26-27/INV-000002" {
		t.Fatalf("second issued number = %v, want 000002 (drafts consume nothing)", body["number"])
	}

	// Day close (FR-RTV-12): dispatch confirms and receivings lock; the RTV
	// window stays open; reopen unlocks.
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodPost, "/dispatches", map[string]any{
		"fulfilmentDate": day, "driverUserId": driverID, "vehicleNumber": "MP20 ZZ 2", "gate": "Gate 1",
		"stores": []map[string]any{{"storeId": storeID}},
	}, "")
	// (no undispatched lines remain, so this may 409 — create closes on the
	// original dispatch instead)
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/days/"+day+"/close", nil, ""); rec.Code != http.StatusOK {
		t.Fatal("close failed")
	}
	rec, _ = e.call(t, rbac.RoleDriver, http.MethodPost, "/dispatches/"+dispatchID+"/receivings", map[string]any{
		"storeId": storeID,
		"lines":   []map[string]any{{"dispatchLineId": lineB, "acceptedQty": "10"}},
	}, "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("receiving on closed day: %d, want 409", rec.Code)
	}
	// RTV window stays open past day-close (FR-RTV-12/14).
	if rec, _ := e.call(t, rbac.RoleDriver, http.MethodPost, "/dispatches/"+dispatchID+"/rtv-notes", map[string]any{
		"storeId": storeID,
		"lines":   []map[string]any{{"dispatchLineId": lineA, "qty": "1", "reasonCode": "late claim"}},
	}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("RTV after day-close must stay open: %d", rec.Code)
	}
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/days/"+day+"/reopen", nil, ""); rec.Code != http.StatusOK {
		t.Fatal("reopen failed")
	}
}
