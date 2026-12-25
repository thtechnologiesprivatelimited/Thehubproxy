package testsuites

import (
	"net/http"
	"strings"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// TestDispatchReceivingLossCycle: the evening — dispatch over a completed
// store, driver receiving with typed remainders, a later damage note, the
// over-return guard, re-inspection back to graded stock, and the loss and
// fill-rate math to the rupee.
func TestDispatchReceivingLossCycle(t *testing.T) {
	e := newEnv(t)
	appleID, _, blinkit := e.seedCatalog(t)
	day := "2026-07-25"

	// Store + PO with rate 40 (loss valuation needs the billed rate).
	rec, body := e.importIndent(t, blinkit, day, "", false, [][]any{
		indentHeader,
		{"JBP-77", "BLK-APL", "Apple", 100, "kg", 40},
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("indent: %d %s", rec.Code, rec.Body.String())
	}
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/channels/"+blinkit+"/stores", nil, "")
	var storeID string
	for _, s := range body["stores"].([]any) {
		if s.(map[string]any)["storeCode"] == "JBP-77" {
			storeID = s.(map[string]any)["id"].(string)
		}
	}

	// Graded stock, work order, pack 60 good, confirm + complete segregation.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Evening Vendor", "type": "mandi", "phone": "9555550005"}, "")
	vendorID := body["id"].(string)
	e.gradedStock(t, appleID, vendorID, day, "100")
	packerID := e.userID(t, rbac.RolePacker)
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/work-orders", map[string]any{
		"fulfilmentDate": day, "assignedUserId": packerID,
		"lines": []map[string]any{{
			"itemId": appleID, "grade": "A", "targetQty": "60", "packCount": 10,
			"channelId": blinkit, "storeId": storeID,
		}},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatal("WO failed")
	}
	rec, body = e.call(t, rbac.RolePacker, http.MethodGet, "/work-orders?date="+day, nil, "")
	lineID := body["workOrders"].([]any)[0].(map[string]any)["lines"].([]any)[0].(map[string]any)["id"].(string)
	if rec, _ := e.call(t, rbac.RolePacker, http.MethodPost, "/work-order-lines/"+lineID+"/packing",
		map[string]any{"inputQty": "60", "goodQty": "60"}, ""); rec.Code != http.StatusCreated {
		t.Fatal("packing failed")
	}
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodGet, "/segregation?date="+day, nil, "")
	segLineID := body["stores"].([]any)[0].(map[string]any)["lines"].([]any)[0].(map[string]any)["id"].(string)
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPatch, "/segregation/lines/"+segLineID, map[string]any{}, ""); rec.Code != http.StatusOK {
		t.Fatal("confirm failed")
	}
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/segregation/stores/"+storeID+"/complete",
		map[string]any{"date": day}, ""); rec.Code != http.StatusOK {
		t.Fatal("complete failed")
	}

	// Driver master (FR-DSP-01/02): profile the Driver-role user.
	driverID := e.userID(t, rbac.RoleDriver)
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/drivers", map[string]any{
		"userId": driverID, "licenseNumber": "MP20-2026-778", "licenseExpiry": "2027-03-31",
	}, ""); rec.Code != http.StatusOK {
		t.Fatal("driver profile failed")
	}

	// Vehicle number is mandatory (FR-DSP-03).
	rec, _ = e.call(t, rbac.RoleSupervisor, http.MethodPost, "/dispatches", map[string]any{
		"fulfilmentDate": day, "driverUserId": driverID,
		"stores": []map[string]any{{"storeId": storeID, "crates": 10, "boxes": 4}},
	}, "")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("dispatch without vehicle: %d", rec.Code)
	}

	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodPost, "/dispatches", map[string]any{
		"fulfilmentDate": day, "driverUserId": driverID, "vehicleNumber": "MP20 AB 1234", "gate": "G1",
		"stores": []map[string]any{{"storeId": storeID, "crates": 10, "boxes": 4}},
	}, "")
	if rec.Code != http.StatusCreated || body["lines"].(float64) != 1 {
		t.Fatalf("dispatch: %d %v", rec.Code, body)
	}
	dispatchID := body["id"].(string)

	// Container counts hit the channel-side ledger (FR-DSP-05/FR-CRT-02).
	e.clearTripForDeparture(t, dispatchID)
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/dispatches/"+dispatchID+"/confirm", nil, ""); rec.Code != http.StatusOK {
		t.Fatal("dispatch confirm failed")
	}
	// Packed bucket empties on confirmation (FR-DSP-07).
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodGet, "/stock/current", nil, "")
	grades := body["stock"].([]any)[0].(map[string]any)["byGrade"].(map[string]any)
	if grades["P"] != nil || grades["A"] != "40" {
		t.Fatalf("stock after dispatch = %v, want A 40 and no P", grades)
	}

	// Driver's own trip view; the trip must show the line (FR-DSP-08).
	rec, body = e.call(t, rbac.RoleDriver, http.MethodGet, "/dispatches/"+dispatchID+"/trip", nil, "")
	if rec.Code != http.StatusOK || len(body["lines"].([]any)) != 1 {
		t.Fatalf("trip view: %d %v", rec.Code, body)
	}
	tripLineID := body["lines"].([]any)[0].(map[string]any)["id"].(string)

	// Receiving: 50 accepted + 4 rejected-at-gate (quality) + 6 not-sent = 60
	// (FR-RTV-13); a mismatched sum is rejected first.
	rec, _ = e.call(t, rbac.RoleDriver, http.MethodPost, "/dispatches/"+dispatchID+"/receivings", map[string]any{
		"storeId": storeID,
		"lines": []map[string]any{{
			"dispatchLineId": tripLineID, "acceptedQty": "50", "gateRejectedQty": "4",
			"gateReasonCode": "quality", "notSentReasonCode": "other", "notSentQty": "5",
		}},
	}, "")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("bad receiving sum accepted: %d", rec.Code)
	}
	rec, body = e.call(t, rbac.RoleDriver, http.MethodPost, "/dispatches/"+dispatchID+"/receivings", map[string]any{
		"storeId": storeID, "acknowledgmentRef": "GRN-991",
		"lines": []map[string]any{{
			"dispatchLineId": tripLineID, "acceptedQty": "50", "gateRejectedQty": "4",
			"gateReasonCode": "quality", "notSentReasonCode": "other", "notSentQty": "6",
		}},
	}, "")
	if rec.Code != http.StatusCreated || body["rtvNoteCreated"] != true {
		t.Fatalf("receiving: %d %v", rec.Code, body)
	}

	// Fill rate (FR-RTV-11): ordered 100, delivered 60 − 10 = 50 → 50%.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/analytics/fill-rate?date="+day, nil, "")
	fr := body["rows"].([]any)[0].(map[string]any)
	if fr["ordered"] != "100" || fr["delivered"] != "50" || fr["fillPct"] != "50" {
		t.Fatalf("fill rate = %v", fr)
	}

	// A later damage note: 3 kg at rate 40 → 120 (FR-RTV-14 within window).
	rec, _ = e.call(t, rbac.RoleDriver, http.MethodPost, "/dispatches/"+dispatchID+"/rtv-notes", map[string]any{
		"storeId": storeID,
		"lines":   []map[string]any{{"dispatchLineId": tripLineID, "qty": "3", "reasonCode": "crushed"}},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("damage note: %d %s", rec.Code, rec.Body.String())
	}
	// Over-return guard names dispatched and already-returned (FR-RTV-04).
	rec, _ = e.call(t, rbac.RoleDriver, http.MethodPost, "/dispatches/"+dispatchID+"/rtv-notes", map[string]any{
		"storeId": storeID,
		"lines":   []map[string]any{{"dispatchLineId": tripLineID, "qty": "48"}},
	}, "")
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "already returned 13") {
		t.Fatalf("over-return: %d %s", rec.Code, rec.Body.String())
	}

	// Loss (FR-RTV-05): damage side = (4 + 3) × 40 = 280; not-sent = 6 × 40 =
	// 240 reported separately (Q-03).
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/loss?date="+day, nil, "")
	loss := body["channels"].([]any)[0].(map[string]any)
	if loss["damageLoss"] != "280" || loss["notSentValue"] != "240" {
		t.Fatalf("loss = %v", loss)
	}

	// Re-inspection of the gate rejection: 3 good back to grade A stock,
	// 1 waste with mandatory video (FR-RTV-06/07/08).
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodGet, "/dispatches/"+dispatchID+"/rtv", nil, "")
	var gateLine string
	for _, l := range body["lines"].([]any) {
		m := l.(map[string]any)
		if m["type"] == "gate_rejected" {
			gateLine = m["id"].(string)
		}
	}
	if gateLine == "" {
		t.Fatal("gate_rejected rtv line not found")
	}
	rec, _ = e.call(t, rbac.RoleSupervisor, http.MethodPost, "/rtv-lines/"+gateLine+"/reinspect",
		map[string]any{"goodQty": "3", "wasteQty": "1"}, "")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("reinspect waste without video: %d", rec.Code)
	}
	videoID := e.uploadMedia(t, rbac.RoleSupervisor, "wastage_video", []byte("rtv-evidence"))
	rec, _ = e.call(t, rbac.RoleSupervisor, http.MethodPost, "/rtv-lines/"+gateLine+"/reinspect",
		map[string]any{"goodQty": "3", "wasteQty": "1", "videoMediaId": videoID}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("reinspect: %d %s", rec.Code, rec.Body.String())
	}
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodGet, "/stock/current", nil, "")
	grades = body["stock"].([]any)[0].(map[string]any)["byGrade"].(map[string]any)
	if grades["A"] != "43" {
		t.Fatalf("grade A after re-inspection = %v, want 43", grades["A"])
	}
}

// Developer request #12: closing the day must answer "was every order served?"
// per item, store and channel, with shortfalls flagged and one overall verdict.
func TestDayFulfilmentReport(t *testing.T) {
	e := newEnv(t)
	itemID, storeID, blinkit := e.seedCatalog(t)
	day := "2026-10-20"

	// Order 40, and leave it entirely unserved: nothing dispatched.
	if rec, _ := e.importIndent(t, blinkit, day, "", false,
		[][]any{indentHeader, {"JBP-01", "BLK-APL", "Apple", 40, "kg", 62}}); rec.Code != http.StatusCreated {
		t.Fatalf("import: %d", rec.Code)
	}
	_ = itemID
	_ = storeID

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/days/"+day+"/fulfilment", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("fulfilment: %d %s", rec.Code, rec.Body.String())
	}
	if body["status"] != "incomplete" {
		t.Errorf("status = %v, want incomplete — 40 kg was ordered and none went out", body["status"])
	}
	rows := body["rows"].([]any)
	if len(rows) != 1 {
		t.Fatalf("%d rows, want 1", len(rows))
	}
	r := rows[0].(map[string]any)
	if r["ordered"] != "40" || r["delivered"] != "0" || r["shortfall"] != "40" {
		t.Errorf("row = ordered %v delivered %v short %v, want 40/0/40",
			r["ordered"], r["delivered"], r["shortfall"])
	}
	// The grain the request asks for.
	for _, k := range []string{"channel", "storeCode", "nameEn"} {
		if r[k] == nil || r[k] == "" {
			t.Errorf("row is missing %s — the report is per item, store AND channel", k)
		}
	}
	if got := body["shortRows"].(float64); got != 1 {
		t.Errorf("shortRows = %v, want 1", got)
	}
}

// A day with demand still sitting in quarantine is NOT complete, however well
// the mapped part was served: an unmapped code was never ordered as far as the
// rest of the report can see, so without this the day reads Complete while a
// whole channel code went unserved.
func TestDayIsIncompleteWhileAnythingIsUnmapped(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)
	day := "2026-10-21"

	if rec, _ := e.importIndent(t, blinkit, day, "", false,
		[][]any{indentHeader, {"JBP-01", "BLK-UNKNOWN", "Never Seen", 5, "2 units", 20}}); rec.Code != http.StatusCreated {
		t.Fatalf("import: %d", rec.Code)
	}
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/days/"+day+"/fulfilment", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("fulfilment: %d", rec.Code)
	}
	// No ordered rows at all — the demand never became a PO line.
	if len(body["rows"].([]any)) != 0 {
		t.Fatalf("want no rows, got %v", body["rows"])
	}
	if body["openQuarantine"].(float64) != 1 {
		t.Fatalf("openQuarantine = %v, want 1", body["openQuarantine"])
	}
	if body["status"] != "incomplete" {
		t.Error("a day with unmapped demand reported itself complete")
	}
}

// Developer request #13: only an Admin may reopen a closed day. The permission
// was already right — the route needs RTV:Full and a Supervisor holds only
// RTV:Write — but nothing held it there, so a well-meaning widening of the
// route to Write would have gone unnoticed. Day-close locks dispatch and
// receiving records; whoever can unlock them can rewrite a settled day.
func TestOnlyAdminCanReopenAClosedDay(t *testing.T) {
	e := newEnv(t)
	day := "2026-10-30"

	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/days/"+day+"/close", map[string]any{}, ""); rec.Code != http.StatusOK {
		t.Fatalf("close: %d %s", rec.Code, rec.Body.String())
	}

	for _, role := range []string{rbac.RoleSupervisor, rbac.RolePacker, rbac.RoleDriver} {
		rec, _ := e.call(t, role, http.MethodPost, "/days/"+day+"/reopen", map[string]any{}, "")
		if rec.Code != http.StatusForbidden {
			t.Errorf("%s reopening a closed day: %d, want 403", role, rec.Code)
		}
	}

	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/days/"+day+"/reopen", map[string]any{}, ""); rec.Code != http.StatusOK {
		t.Fatalf("admin reopen: %d %s", rec.Code, rec.Body.String())
	}

	// And it leaves a trace: reopening unlocks records that were settled, so
	// who did it and when has to survive.
	_, audit := e.call(t, rbac.RoleAdmin, http.MethodGet, "/audit-log", nil, "")
	found := false
	for _, entry := range audit["entries"].([]any) {
		if entry.(map[string]any)["action"] == "day.reopened" {
			found = true
		}
	}
	if !found {
		t.Error("reopening a day left no audit entry")
	}
}

// Developer request #9: the driver can attach a photo and a note at delivery,
// and Admin can see both. Without it a disputed delivery is one person's word a
// week later.
func TestDriverDeliveryProofReachesAdmin(t *testing.T) {
	e := newEnv(t)
	dispatchID, tripLineID, storeID, _ := e.confirmedDispatch(t, "2026-11-10")

	// The photo is uploaded by a role that HAS media write. A Driver cannot
	// upload today: POST /media is gated on GRD, which no driver holds — see
	// the note in rtv.go. The receiving path below is what request #9 needs and
	// works now; the driver-side capture unblocks the moment that permission is
	// settled, without any change here.
	mediaID := e.uploadMedia(t, rbac.RoleSupervisor, "photo", []byte("photo-bytes"))

	rec, _ := e.call(t, rbac.RoleDriver, http.MethodPost, "/dispatches/"+dispatchID+"/receivings",
		map[string]any{
			"storeId": storeID, "acknowledgmentRef": "GRN-PROOF",
			"proofMediaId": mediaID,
			"driverNote":   "Store bay was blocked; left with the supervisor.",
			"lines":        []map[string]any{{"dispatchLineId": tripLineID, "acceptedQty": "60"}},
		}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("receiving with proof: %d %s", rec.Code, rec.Body.String())
	}

	// Admin reads it back on the trip's delivered lines.
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/dispatches/"+dispatchID+"/rtv", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("rtv: %d", rec.Code)
	}
	found := false
	for _, d := range body["deliveries"].([]any) {
		dv := d.(map[string]any)
		if dv["proofMediaId"] == mediaID {
			found = true
			if dv["driverNote"] == "" {
				t.Error("the note was dropped")
			}
		}
	}
	if !found {
		t.Errorf("the delivery proof never reached Admin: %v", body["deliveries"])
	}
}

// A day nobody ordered on is NOT a day that went well.
//
// The verdict was two-state, so a date with no demand had nothing short and
// nothing unmapped and came back "complete" — a green badge on a day where no
// work happened. That is precisely what an Admin who lands on the wrong date
// sees, and "complete" is the one word that stops them looking further.
func TestFulfilmentDistinguishesNothingOrderedFromComplete(t *testing.T) {
	e := newEnv(t)

	// A date the suite never touches: no indents, no dispatches, nothing.
	_, quiet := e.call(t, rbac.RoleSupervisor, http.MethodGet, "/days/2026-03-04/fulfilment", nil, "")
	if quiet["status"] != "nothing_ordered" {
		t.Errorf("a day with no demand: status = %v, want nothing_ordered", quiet["status"])
	}
	if n, _ := quiet["totalRows"].(float64); n != 0 {
		t.Errorf("a day with no demand has %v rows", n)
	}
}
