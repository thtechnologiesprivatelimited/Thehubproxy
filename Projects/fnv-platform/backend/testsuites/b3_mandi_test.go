package testsuites

import (
	"bytes"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/platform/idem"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// TestMandiMorningCycle runs the whole B3 day: plan → purchase with
// pay-at-purchase → stock-in with tare → khata nets the advance → grading
// with video evidence → usable stock feeds the next plan → rate finalization
// → wastage learning.
func TestMandiMorningCycle(t *testing.T) {
	e := newEnv(t)
	appleID, _, blinkit := e.seedCatalog(t)
	day := "2026-07-22"

	// Vendor and tare configuration (crate tare 1.5 kg, FR-CRT-10).
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Mandi Ramesh", "type": "mandi", "phone": "9555550001"}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("vendor: %d", rec.Code)
	}
	vendorID := body["id"].(string)
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPut, "/crates/tare",
		map[string]any{"assetType": "crate", "tareWeightKg": "1.5"}, ""); rec.Code != http.StatusOK {
		t.Fatalf("tare: %d", rec.Code)
	}

	// Demand 100 kg apple → plan says 120 (gross 115, 6 crates × 20).
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/indents/manual", map[string]any{
		"channelId": blinkit, "fulfilmentDate": day,
		"lines": []map[string]any{{"storeCode": "JBP-01", "itemId": appleID, "qty": "100", "uom": "kg"}},
	}, ""); rec.Code != http.StatusCreated {
		t.Fatal("indent failed")
	}
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/purchase-plans/generate?date="+day, nil, ""); rec.Code != http.StatusOK {
		t.Fatal("plan failed")
	}

	// Supervisor buys 120 kg at provisional rate 30, takes 6 crates, pays
	// 2000 by UPI on the spot (pay-at-purchase).
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodPost, "/purchases", map[string]any{
		"vendorId": vendorID, "fulfilmentDate": day,
		"lines": []map[string]any{{
			"itemId": appleID, "qty": "120", "rate": "30", "rateStatus": "provisional", "cratesTaken": 6,
		}},
		"payment": map[string]any{"kind": "partial", "amount": "2000", "mode": "upi", "reference": "UTR-777"},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("purchase: %d %s", rec.Code, rec.Body.String())
	}
	if body["paymentStatus"] != "paid_partial" || body["total"] != "3600" {
		t.Fatalf("purchase response: %v", body)
	}
	purchaseLineID := body["lineIds"].([]any)[0].(string)

	// Khata shows the advance (−2000); crates show 6 with the vendor.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/vendors/"+vendorID+"/khata", nil, "")
	if body["balance"].(string) != "-2000" {
		t.Fatalf("advance balance = %v, want -2000", body["balance"])
	}
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/crates/balances", nil, "")
	if crates := body["vendorSide"].([]any)[0].(map[string]any)["crates"].(string); crates != "6" {
		t.Fatalf("crate balance = %s, want 6", crates)
	}

	// The buying list reaches the phones only once it is released.
	e.releaseDay(t, day)
	// Live progress: required 120, purchased 120, remaining 0 (FR-PUR-09).
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodGet, "/purchases/progress?date="+day, nil, "")
	prog := body["progress"].([]any)[0].(map[string]any)
	if prog["required"] != "120" || prog["purchased"] != "120" || prog["remaining"] != "0" {
		t.Fatalf("progress = %v", prog)
	}

	// Stock-in: gross 123 kg in 2 crates → net 120 (tare 1.5 × 2). Draft
	// posts nothing (FR-STK-03/TC-STK-09).
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodPost, "/stock-ins", map[string]any{
		"fulfilmentDate": day, "vendorId": vendorID, "purchaseLineId": purchaseLineID,
		"itemId": appleID, "grossQty": "123", "crateCount": 2, "rate": "30",
	}, "")
	if rec.Code != http.StatusCreated || body["netQty"].(string) != "120" {
		t.Fatalf("stock-in draft: %d %v", rec.Code, body)
	}
	stockInID := body["id"].(string)
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/vendors/"+vendorID+"/khata", nil, "")
	if body["balance"].(string) != "-2000" {
		t.Fatalf("khata moved before confirmation: %v", body["balance"])
	}

	// Confirmation posts the credit: −2000 + 120×30 = 1600. Excess vs the
	// 100 kg requirement = 20 (FR-STK-02).
	e.gateForTest(t, stockInID)
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodPost, "/stock-ins/"+stockInID+"/confirm", nil, "")
	if rec.Code != http.StatusOK || body["excessQty"].(string) != "20" {
		t.Fatalf("confirm: %d %v", rec.Code, body)
	}
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/vendors/"+vendorID+"/khata", nil, "")
	if body["balance"].(string) != "1600" {
		t.Fatalf("khata after confirm = %v, want 1600 (advance netted)", body["balance"])
	}

	// Grading guards: sum mismatch and missing video are blocked.
	rec, _ = e.call(t, rbac.RoleSupervisor, http.MethodPost, "/gradings", map[string]any{
		"stockInId": stockInID, "gradeA": "90", "gradeB": "20", "reject": "5",
	}, "")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("sum mismatch accepted: %d", rec.Code)
	}
	rec, _ = e.call(t, rbac.RoleSupervisor, http.MethodPost, "/gradings", map[string]any{
		"stockInId": stockInID, "gradeA": "90", "gradeB": "20", "reject": "10",
	}, "")
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "video") {
		t.Fatalf("reject without video accepted: %d %s", rec.Code, rec.Body.String())
	}

	// Upload evidence, then grade 90 A / 20 B / 10 reject.
	videoID := e.uploadMedia(t, rbac.RoleSupervisor, "wastage_video", []byte("fake-mp4-bytes"))
	rec, _ = e.call(t, rbac.RoleSupervisor, http.MethodPost, "/gradings", map[string]any{
		"stockInId": stockInID, "gradeA": "90", "gradeB": "20", "reject": "10", "videoMediaId": videoID,
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("grading: %d %s", rec.Code, rec.Body.String())
	}

	// Stock is now graded: U 0, A 90, B 20 (FR-GRD-09 per-grade tracking).
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodGet, "/stock/current", nil, "")
	stock := body["stock"].([]any)[0].(map[string]any)
	grades := stock["byGrade"].(map[string]any)
	if grades["A"] != "90" || grades["B"] != "20" || grades["U"] != nil {
		t.Fatalf("graded stock = %v", grades)
	}

	// Usable graded stock (110) reduces the NEXT day's buying list:
	// demand 100 → gross 115 − 110 = 5 → 1 crate = 20 (FR-STK-09/FR-PUR-01).
	day2 := "2026-07-23"
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/indents/manual", map[string]any{
		"channelId": blinkit, "fulfilmentDate": day2,
		"lines": []map[string]any{{"storeCode": "JBP-01", "itemId": appleID, "qty": "100", "uom": "kg"}},
	}, ""); rec.Code != http.StatusCreated {
		t.Fatal("day2 indent failed")
	}
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/purchase-plans/generate?date="+day2, nil, ""); rec.Code != http.StatusOK {
		t.Fatal("day2 plan failed")
	}
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/purchase-plans/"+day2, nil, "")
	line := body["lines"].([]any)[0].(map[string]any)
	if line["computedQty"].(string) != "20" {
		t.Fatalf("day2 computed = %v, want 20 (carryover subtracted)", line["computedQty"])
	}
	inputs := line["inputs"].(map[string]any)
	if inputs["usableStock"] != "110" {
		t.Fatalf("usable stock in working = %v, want 110", inputs["usableStock"])
	}

	// Provisional rate finalizes 30 → 28: khata −240 → 1360 (FR-PUR-12).
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodPost, "/purchase-lines/"+purchaseLineID+"/finalize-rate",
		map[string]any{"rate": "28"}, "")
	if rec.Code != http.StatusOK || body["khataDiff"].(string) != "-240" {
		t.Fatalf("finalize: %d %v", rec.Code, body)
	}
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/vendors/"+vendorID+"/khata", nil, "")
	if body["balance"].(string) != "1360" {
		t.Fatalf("khata after finalization = %v, want 1360", body["balance"])
	}

	// Learning: 120 inspected, 110 good → 8.333% (FR-GRD-06; packing stage
	// treated as lossless until B4).
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/jobs/wastage-learn", nil, ""); rec.Code != http.StatusOK {
		t.Fatal("learn failed")
	}
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/items/"+appleID+"/wastage-learning", nil, "")
	if body["learnedPct"].(string) != "8.333" {
		t.Fatalf("learned = %v, want 8.333", body["learnedPct"])
	}

	// Crate return above the balance is rejected with the balance shown.
	rec, _ = e.call(t, rbac.RoleSupervisor, http.MethodPost, "/crates/vendor-returns",
		map[string]any{"vendorId": vendorID, "count": 7}, "")
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "6") {
		t.Fatalf("over-return: %d %s", rec.Code, rec.Body.String())
	}
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/crates/vendor-returns",
		map[string]any{"vendorId": vendorID, "count": 4}, ""); rec.Code != http.StatusCreated {
		t.Fatal("valid return failed")
	}
}

func TestPlausibilityConfirmationFlow(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Band Vendor", "type": "mandi", "phone": "9555550002"}, "")
	vendorID := body["id"].(string)

	// Set plausibility ranges on the item (FR-ITM-16).
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch, "/items/"+appleID,
		map[string]any{"rateBandMin": "20", "rateBandMax": "40", "maxEntryQty": "200"}, ""); rec.Code != http.StatusOK {
		t.Fatal("band patch failed")
	}

	// Rate 300 without confirmation → 422 naming the deviation (FR-PUR-13).
	entry := map[string]any{
		"vendorId": vendorID, "fulfilmentDate": "2026-07-22",
		"lines": []map[string]any{{"itemId": appleID, "qty": "10", "rate": "300"}},
	}
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodPost, "/purchases", entry, "")
	if rec.Code != http.StatusUnprocessableEntity || body["requiresConfirmation"] != true {
		t.Fatalf("deviation accepted silently: %d %v", rec.Code, body)
	}

	// Confirmed entry saves and carries the recorded deviation for review.
	entry["lines"] = []map[string]any{{"itemId": appleID, "qty": "10", "rate": "300", "confirmed": true}}
	rec, _ = e.call(t, rbac.RoleSupervisor, http.MethodPost, "/purchases", entry, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("confirmed entry: %d %s", rec.Code, rec.Body.String())
	}
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodGet, "/purchases?date=2026-07-22", nil, "")
	pline := body["purchases"].([]any)[0].(map[string]any)["lines"].([]any)[0].(map[string]any)
	if pline["deviation"] == nil {
		t.Fatal("deviation not recorded on the line")
	}
}

func (e *env) uploadMedia(t *testing.T, role, kind string, content []byte) string {
	t.Helper()
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	part, _ := mw.CreateFormFile("file", "evidence.mp4")
	_, _ = part.Write(content)
	_ = mw.WriteField("kind", kind)
	_ = mw.Close()

	req := httptest.NewRequest(http.MethodPost, "/api/v1/media", &body)
	req.Header.Set("Authorization", "Bearer "+e.tokens[role])
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set(idem.Header, uuid.NewString())
	rec := httptest.NewRecorder()
	e.handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("media upload: %d %s", rec.Code, rec.Body.String())
	}
	var parsed map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &parsed)
	return parsed["id"].(string)
}

// Developer request #3: produce bought by the crate is counted in crates at the
// mandi, so the buyer enters crates and the system does the arithmetic.
func TestPurchaseByTheCrate(t *testing.T) {
	e := newEnv(t)
	itemID, _, _ := e.seedCatalog(t)
	vendorID := e.seedVendor(t)

	// 20 kg per crate.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch, "/items/"+itemID,
		map[string]any{"crateKg": "20"}, ""); rec.Code != http.StatusOK {
		t.Fatalf("set crate kg: %d", rec.Code)
	}

	rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/purchases", map[string]any{
		"vendorId": vendorID, "fulfilmentDate": "2026-11-20",
		"lines": []map[string]any{{
			"itemId": itemID, "qty": "3", "uom": "crate", "rate": "60",
		}},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("crate purchase: %d %s", rec.Code, rec.Body.String())
	}

	_, body := e.call(t, rbac.RoleSupervisor, http.MethodGet, "/purchases?date=2026-11-20", nil, "")
	line := body["purchases"].([]any)[0].(map[string]any)["lines"].([]any)[0].(map[string]any)

	// 3 crates x 20 kg = 60 kg stored, priced at the per-kg rate the vendor
	// quoted — the rate does NOT convert, only the quantity.
	if line["qty"] != float64(60) && line["qty"] != "60" {
		t.Errorf("qty = %v, want 60 (3 crates x 20 kg)", line["qty"])
	}
	// And the crates are recorded as owed: entering crates without this would
	// walk away with the vendor's crates and no record of it.
	if line["cratesTaken"] != float64(3) {
		t.Errorf("cratesTaken = %v, want 3", line["cratesTaken"])
	}

	// An item with no crate weight cannot be bought by the crate: the
	// conversion would have to be invented.
	rec, _ = e.call(t, rbac.RoleAdmin, http.MethodPost, "/items",
		map[string]any{"productCode": "NOCRATE", "nameEn": "No Crate Weight"}, "")
	var plain map[string]any
	_, plain = e.call(t, rbac.RoleAdmin, http.MethodGet, "/items?q=No%20Crate%20Weight", nil, "")
	plainID := plain["items"].([]any)[0].(map[string]any)["id"].(string)
	rec, _ = e.call(t, rbac.RoleSupervisor, http.MethodPost, "/purchases", map[string]any{
		"vendorId": vendorID, "fulfilmentDate": "2026-11-20",
		"lines": []map[string]any{{"itemId": plainID, "qty": "2", "uom": "crate", "rate": "50"}},
	}, "")
	if rec.Code != http.StatusBadRequest {
		t.Errorf("crate purchase without a crate weight: %d, want 400", rec.Code)
	}
}

// seedVendor creates a vendor for tests that only need one to exist.
func (e *env) seedVendor(t *testing.T) string {
	t.Helper()
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Crate Vendor", "type": "mandi", "phone": "9555559999"}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("seed vendor: %d %s", rec.Code, rec.Body.String())
	}
	return body["id"].(string)
}

// Buying from a trader is what teaches the system what they sell.
//
// The item picker already narrows to a vendor's own items and falls back to the
// whole catalogue when a vendor has none — which was every vendor, because
// nothing ever wrote to item_vendors. Mapping 158 items across 18 traders by
// hand was never going to happen; a purchase is the honest signal.
func TestBuyingFromAVendorRecordsWhatTheySell(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)
	_, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Learns By Doing", "type": "mandi", "phone": "9555550021"}, "")
	vendorID := body["id"].(string)

	// Nothing known about this trader yet, so the picker offers everything.
	_, before := e.call(t, rbac.RoleAdmin, http.MethodGet, "/vendors/"+vendorID+"/items", nil, "")
	if n := countAssigned(before); n != 0 {
		t.Fatalf("a new vendor should supply nothing yet, got %d", n)
	}

	rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/purchases", map[string]any{
		"vendorId": vendorID, "fulfilmentDate": "2026-07-24",
		"lines": []map[string]any{{"itemId": appleID, "qty": "10", "rate": "25"}},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("purchase: %d %s", rec.Code, rec.Body.String())
	}

	_, after := e.call(t, rbac.RoleAdmin, http.MethodGet, "/vendors/"+vendorID+"/items", nil, "")
	if n := countAssigned(after); n != 1 {
		t.Fatalf("buying should have recorded the item against the vendor, assigned = %d", n)
	}

	// Buying it again must not disturb the existing mapping — the admin can set
	// a preferred flag on it, and a routine purchase should not overwrite that.
	rec, _ = e.call(t, rbac.RoleSupervisor, http.MethodPost, "/purchases", map[string]any{
		"vendorId": vendorID, "fulfilmentDate": "2026-07-25",
		"lines": []map[string]any{{"itemId": appleID, "qty": "5", "rate": "26"}},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("second purchase: %d %s", rec.Code, rec.Body.String())
	}
	_, twice := e.call(t, rbac.RoleAdmin, http.MethodGet, "/vendors/"+vendorID+"/items", nil, "")
	if n := countAssigned(twice); n != 1 {
		t.Fatalf("buying twice should still be one mapping, got %d", n)
	}
}

// countAssigned counts the items a /vendors/{id}/items response reports as
// supplied by that vendor.
func countAssigned(body map[string]any) int {
	items, _ := body["items"].([]any)
	n := 0
	for _, raw := range items {
		if m, ok := raw.(map[string]any); ok && m["assigned"] == true {
			n++
		}
	}
	return n
}
