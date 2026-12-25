package testsuites

import (
	"net/http"
	"strings"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// TestInvoiceCorrectionAndFilters covers FR-INV-05 (a linked corrective record,
// TC-INV-04) and FR-INV-06 filters (TC-INV-05): an issued invoice is corrected
// by a new draft that copies its lines with corrected_of_id set — the original
// is marked corrected but its number/lines stay intact — and the corrective
// draft issues with its own sequential number. The list filters by store/date.
func TestInvoiceCorrectionAndFilters(t *testing.T) {
	e := newEnv(t)
	day := "2026-09-25"
	e.confirmedDispatch(t, day) // dispatches 60 kg apple to store JBP-88

	_, pos := e.call(t, rbac.RoleAdmin, http.MethodGet, "/pos?date="+day, nil, "")
	var poID string
	for _, p := range pos["pos"].([]any) {
		if p.(map[string]any)["storeCode"] == "JBP-88" {
			poID = p.(map[string]any)["id"].(string)
		}
	}
	if poID == "" {
		t.Fatal("po not found")
	}

	// Draft from PO, then issue → the first number in the series.
	_, inv := e.call(t, rbac.RoleAdmin, http.MethodPost, "/invoices/from-po/"+poID, nil, "")
	invoiceID := inv["id"].(string)
	rec, issued := e.call(t, rbac.RoleAdmin, http.MethodPost, "/invoices/"+invoiceID+"/issue", nil, "")
	if rec.Code != http.StatusOK || !strings.HasSuffix(issued["number"].(string), "000001") {
		t.Fatalf("issue = %d %v (want 200, ...000001)", rec.Code, issued)
	}

	// Correct the issued invoice → a new linked draft, original marked corrected.
	rec, corr := e.call(t, rbac.RoleAdmin, http.MethodPost, "/invoices/"+invoiceID+"/correct", nil, "")
	if rec.Code != http.StatusCreated || corr["correctedOfId"] != invoiceID {
		t.Fatalf("correct = %d %v", rec.Code, corr)
	}
	newID := corr["id"].(string)

	_, list := e.call(t, rbac.RoleAdmin, http.MethodGet, "/invoices?date="+day, nil, "")
	var origStatus, newStatus string
	var newCorrectedOf any
	for _, iv := range list["invoices"].([]any) {
		m := iv.(map[string]any)
		if m["id"] == invoiceID {
			origStatus = m["status"].(string)
		}
		if m["id"] == newID {
			newStatus = m["status"].(string)
			newCorrectedOf = m["correctedOfId"]
		}
	}
	if origStatus != "corrected" || newStatus != "draft" || newCorrectedOf != invoiceID {
		t.Fatalf("after correct: orig=%s new=%s correctedOf=%v", origStatus, newStatus, newCorrectedOf)
	}

	// The corrective draft copied the original's line (billable 60) and is
	// amendable, then issues with the next sequential number.
	_, newInv := e.call(t, rbac.RoleAdmin, http.MethodGet, "/invoices/"+newID, nil, "")
	line := newInv["lines"].([]any)[0].(map[string]any)
	if line["billableQty"] != "60" {
		t.Fatalf("corrective line billable = %v, want 60", line["billableQty"])
	}
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch, "/invoices/"+newID+"/lines/"+line["id"].(string),
		map[string]any{"billableQty": "55"}, ""); rec.Code != http.StatusOK {
		t.Fatalf("amend corrective: %d", rec.Code)
	}
	rec, issued2 := e.call(t, rbac.RoleAdmin, http.MethodPost, "/invoices/"+newID+"/issue", nil, "")
	if rec.Code != http.StatusOK || !strings.HasSuffix(issued2["number"].(string), "000002") {
		t.Fatalf("corrective issue = %d %v (want ...000002)", rec.Code, issued2)
	}

	// Correcting the now-corrected original is rejected.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/invoices/"+invoiceID+"/correct", nil, ""); rec.Code != http.StatusConflict {
		t.Fatalf("re-correct: %d, want 409", rec.Code)
	}
	if n := e.auditCount(t, "invoice.corrected", invoiceID); n != 1 {
		t.Fatalf("invoice.corrected audit = %d, want 1", n)
	}

	// FR-INV-06 filters: store JBP-88 has both invoices; a bogus store has none.
	_, byStore := e.call(t, rbac.RoleAdmin, http.MethodGet, "/invoices?store=JBP-88", nil, "")
	if len(byStore["invoices"].([]any)) != 2 {
		t.Fatalf("store filter = %d, want 2", len(byStore["invoices"].([]any)))
	}
	_, none := e.call(t, rbac.RoleAdmin, http.MethodGet, "/invoices?store=ZZZ-00", nil, "")
	if len(none["invoices"].([]any)) != 0 {
		t.Fatalf("bogus store filter = %d, want 0", len(none["invoices"].([]any)))
	}
	_, otherDay := e.call(t, rbac.RoleAdmin, http.MethodGet, "/invoices?from=2026-10-01&to=2026-10-02", nil, "")
	if len(otherDay["invoices"].([]any)) != 0 {
		t.Fatalf("out-of-range date filter = %d, want 0", len(otherDay["invoices"].([]any)))
	}
}
