package testsuites

import (
	"net/http"
	"strings"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/ledger"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// confirmedDispatch runs the pipeline to a confirmed dispatch of 60 kg apple to
// one store with 10 crates + 4 boxes, and returns the dispatch id, its trip
// line id, the store id and the apple item id.
// confirmedDispatchDraft builds a trip ready to send, but leaves it a draft so
// a test can exercise what happens before confirmation.
func (e *env) confirmedDispatchDraft(t *testing.T, day string) (dispatchID, tripLineID, storeID, appleID string) {
	t.Helper()
	var blinkit string
	appleID, _, blinkit = e.seedCatalog(t)

	if rec, _ := e.importIndent(t, blinkit, day, "", false, [][]any{
		indentHeader,
		{"JBP-88", "BLK-APL", "Apple", 100, "kg", 40},
	}); rec.Code != http.StatusCreated {
		t.Fatalf("indent: %d", rec.Code)
	}
	_, sBody := e.call(t, rbac.RoleAdmin, http.MethodGet, "/channels/"+blinkit+"/stores", nil, "")
	for _, s := range sBody["stores"].([]any) {
		if s.(map[string]any)["storeCode"] == "JBP-88" {
			storeID = s.(map[string]any)["id"].(string)
		}
	}

	_, vBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Dispatch Mandi", "type": "mandi", "phone": "9777700001"}, "")
	e.gradedStock(t, appleID, vBody["id"].(string), day, "100")

	packerID := e.userID(t, rbac.RolePacker)
	e.call(t, rbac.RoleAdmin, http.MethodPost, "/work-orders", map[string]any{
		"fulfilmentDate": day, "assignedUserId": packerID,
		"lines": []map[string]any{{
			"itemId": appleID, "grade": "A", "targetQty": "60", "packCount": 10,
			"channelId": blinkit, "storeId": storeID,
		}},
	}, "")
	_, woList := e.call(t, rbac.RolePacker, http.MethodGet, "/work-orders?date="+day, nil, "")
	woLineID := woList["workOrders"].([]any)[0].(map[string]any)["lines"].([]any)[0].(map[string]any)["id"].(string)
	if rec, _ := e.call(t, rbac.RolePacker, http.MethodPost, "/work-order-lines/"+woLineID+"/packing",
		map[string]any{"inputQty": "60", "goodQty": "60"}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("packing: %d", rec.Code)
	}
	_, seg := e.call(t, rbac.RoleSupervisor, http.MethodGet, "/segregation?date="+day, nil, "")
	segLineID := seg["stores"].([]any)[0].(map[string]any)["lines"].([]any)[0].(map[string]any)["id"].(string)
	e.call(t, rbac.RoleSupervisor, http.MethodPatch, "/segregation/lines/"+segLineID, map[string]any{}, "")
	e.call(t, rbac.RoleSupervisor, http.MethodPost, "/segregation/stores/"+storeID+"/complete", map[string]any{"date": day}, "")

	driverID := e.userID(t, rbac.RoleDriver)
	e.call(t, rbac.RoleAdmin, http.MethodPost, "/drivers", map[string]any{
		"userId": driverID, "licenseNumber": "MP20-2026-999", "licenseExpiry": "2027-06-30",
	}, "")

	_, dBody := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/dispatches", map[string]any{
		"fulfilmentDate": day, "driverUserId": driverID, "vehicleNumber": "MP20 CD 5678", "gate": "G1",
		"stores": []map[string]any{{"storeId": storeID, "crates": 10, "boxes": 4}},
	}, "")
	dispatchID = dBody["id"].(string)
	_, trip := e.call(t, rbac.RoleSupervisor, http.MethodGet, "/dispatches/"+dispatchID+"/trip", nil, "")
	tripLineID = trip["lines"].([]any)[0].(map[string]any)["id"].(string)
	return dispatchID, tripLineID, storeID, appleID
}

// confirmedDispatch builds the same trip and sends it off, which is what almost
// every downstream test wants.
func (e *env) confirmedDispatch(t *testing.T, day string) (dispatchID, tripLineID, storeID, appleID string) {
	t.Helper()
	dispatchID, tripLineID, storeID, appleID = e.confirmedDispatchDraft(t, day)
	e.clearTripForDeparture(t, dispatchID)
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/dispatches/"+dispatchID+"/confirm", nil, ""); rec.Code != http.StatusOK {
		t.Fatalf("dispatch confirm: %d", rec.Code)
	}
	return dispatchID, tripLineID, storeID, appleID
}

// TestGateScanAndDispatchCorrection covers FR-DSP-06 (gate scans stored with
// barcode/gate/driver/timestamp, TC-DSP-05) and FR-DSP-09 (Admin correction of
// a confirmed dispatch reverses its ledger movements, TC-DSP-08).
func TestGateScanAndDispatchCorrection(t *testing.T) {
	e := newEnv(t)
	day := "2026-09-15"
	dispatchID, tripLineID, storeID, appleID := e.confirmedDispatch(t, day)

	// FR-DSP-06: gate scans append to the line with gate + driver + ts.
	//
	// The trip already carries one scan per line — that is how it was cleared to
	// leave, now that the gate scan is the check rather than an office tick. So
	// these two are the SECOND and third, and the assertion counts from there.
	_, before := e.call(t, rbac.RoleDriver, http.MethodGet, "/dispatches/"+dispatchID+"/trip", nil, "")
	scansBefore := len(before["lines"].([]any)[0].(map[string]any)["scans"].([]any))
	for i := 0; i < 2; i++ {
		if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/dispatch-lines/"+tripLineID+"/scan",
			map[string]any{"barcode": "8901234567890"}, ""); rec.Code != http.StatusCreated {
			t.Fatalf("gate scan %d: %d", i, rec.Code)
		}
	}
	_, trip := e.call(t, rbac.RoleDriver, http.MethodGet, "/dispatches/"+dispatchID+"/trip", nil, "")
	scans := trip["lines"].([]any)[0].(map[string]any)["scans"].([]any)
	if len(scans) != scansBefore+2 {
		t.Fatalf("scans = %d, want %d", len(scans), scansBefore+2)
	}
	last := scans[len(scans)-1].(map[string]any)
	if last["barcode"] != "8901234567890" || last["gate"] != "G1" || last["driverId"] == nil {
		t.Fatalf("scan = %v (want barcode + gate G1 + driverId)", last)
	}

	// FR-DSP-09: confirm posted apple/P −60 and the store's crates/boxes; after
	// confirmation apple/P is 0 and the store holds 10 crates + 4 boxes.
	e.ledgerCheck(t, ledger.StockItem, appleID+"/P", "0")
	e.ledgerCheck(t, ledger.CrateStore, storeID+"/crate", "10")
	e.ledgerCheck(t, ledger.CrateStore, storeID+"/insulated_box", "4")

	// A Supervisor cannot correct (route needs Full).
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/dispatches/"+dispatchID+"/admin-correct",
		map[string]any{"reason": "x"}, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("supervisor correct: %d, want 403", rec.Code)
	}

	// Admin corrects: every ledger movement the dispatch made reverses.
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/dispatches/"+dispatchID+"/admin-correct",
		map[string]any{"reason": "wrong vehicle"}, "")
	if rec.Code != http.StatusOK || body["reversedAccounts"].(float64) != 3 {
		t.Fatalf("admin correct = %d %v (want 200, 3 accounts)", rec.Code, body)
	}
	// Packed goods return; the store's container balances go back to zero.
	e.ledgerCheck(t, ledger.StockItem, appleID+"/P", "60")
	e.ledgerCheck(t, ledger.CrateStore, storeID+"/crate", "0")
	e.ledgerCheck(t, ledger.CrateStore, storeID+"/insulated_box", "0")

	if n := e.auditCount(t, "dispatch.corrected", dispatchID); n != 1 {
		t.Fatalf("dispatch.corrected audit rows = %d, want 1", n)
	}
	// A second correction is rejected (no longer confirmed).
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/dispatches/"+dispatchID+"/admin-correct",
		map[string]any{"reason": "again"}, ""); rec.Code != http.StatusConflict {
		t.Fatalf("double correct: %d, want 409", rec.Code)
	}

	e.assertNoDrift(t)
}

// Developer request #10: a trip records when it left and when it came back.
// confirmed_at is when a supervisor signed it off, which is a different fact.
func TestTripDepartureAndReturnTimes(t *testing.T) {
	e := newEnv(t)
	dispatchID, _, _, _ := e.confirmedDispatch(t, "2026-10-25")

	// Return before departure is refused: the pair is an interval, not two
	// independent stamps.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/dispatches/"+dispatchID+"/return", nil, ""); rec.Code != http.StatusConflict {
		t.Fatalf("return before departure: %d, want 409", rec.Code)
	}

	rec, body := e.call(t, rbac.RoleDriver, http.MethodPost, "/dispatches/"+dispatchID+"/depart", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("depart: %d %s", rec.Code, rec.Body.String())
	}
	if body["departed_at"] == nil {
		t.Fatal("departure returned no timestamp")
	}
	// Stamping twice is refused rather than silently overwriting the first,
	// which would lose the real departure.
	if rec, _ := e.call(t, rbac.RoleDriver, http.MethodPost, "/dispatches/"+dispatchID+"/depart", nil, ""); rec.Code != http.StatusConflict {
		t.Errorf("second departure: %d, want 409", rec.Code)
	}

	if rec, _ := e.call(t, rbac.RoleDriver, http.MethodPost, "/dispatches/"+dispatchID+"/return", nil, ""); rec.Code != http.StatusOK {
		t.Fatalf("return: %d", rec.Code)
	}

	// Both show on the trip the driver and Admin already read.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/dispatches/"+dispatchID+"/trip", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("trip: %d", rec.Code)
	}
	if body["departedAt"] == nil || body["returnedAt"] == nil {
		t.Errorf("trip payload missing the stamps: departed=%v returned=%v",
			body["departedAt"], body["returnedAt"])
	}
}

// clearTripForDeparture makes every line on a draft trip fit to travel — by
// SCANNING it at the gate, which is what actually happens and what confirmation
// now waits on. It used to tick each line off in the admin instead; that second
// check is gone, and a fixture still performing it would be rehearsing a
// workflow nobody uses.
//
// Confirmation refuses while any line is unverified (request #8), so a fixture
// that sends a van off has to do what a supervisor does. Kept as a helper
// rather than repeated, so the day the check gains a second condition there is
// one place to teach it.
func (e *env) clearTripForDeparture(t *testing.T, dispatchID string) {
	t.Helper()
	_, trip := e.call(t, rbac.RoleSupervisor, http.MethodGet, "/dispatches/"+dispatchID+"/trip", nil, "")
	lines, _ := trip["lines"].([]any)
	for _, l := range lines {
		id := l.(map[string]any)["id"].(string)
		rec, _ := e.call(t, rbac.RoleDriver, http.MethodPost,
			"/dispatch-lines/"+id+"/scan", map[string]any{"barcode": "BOX-" + id[:8]}, "")
		if rec.Code != http.StatusOK && rec.Code != http.StatusCreated {
			t.Fatalf("gate scan on line %s: %d %s", id, rec.Code, rec.Body.String())
		}
	}
}

// A trip cannot be sent off until every item on it has been checked.
// Confirmation debits the packed stock and the van leaves, so a line nobody
// looked at is the one thing that must not pass.
//
// The check is the GATE SCAN now, not an office tick — same guarantee, made by
// the person holding the crate.
func TestConfirmRefusesUncheckedLines(t *testing.T) {
	e := newEnv(t)
	day := "2026-12-05"
	dispatchID, tripLineID, _, _ := e.confirmedDispatchDraft(t, day)

	rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/dispatches/"+dispatchID+"/confirm", nil, "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("confirm with nothing verified: %d, want 409", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "never scanned") {
		t.Errorf("the refusal should say what is wrong: %s", rec.Body.String())
	}

	// A driver may scan, but must not EXCUSE their own unscanned line: waiving
	// the check on yourself is not a check.
	if rec, _ := e.call(t, rbac.RoleDriver, http.MethodPost,
		"/dispatch-lines/"+tripLineID+"/verify",
		map[string]any{"reason": "trust me"}, ""); rec.Code != http.StatusForbidden {
		t.Errorf("driver excusing their own line: %d, want 403", rec.Code)
	}

	e.clearTripForDeparture(t, dispatchID)
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/dispatches/"+dispatchID+"/confirm", nil, ""); rec.Code != http.StatusOK {
		t.Fatalf("confirm after scanning every line: %d %s", rec.Code, rec.Body.String())
	}

	// Once it has gone, the record of what was checked at loading is frozen.
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost,
		"/dispatch-lines/"+tripLineID+"/verify", map[string]any{"unverify": true}, ""); rec.Code != http.StatusConflict {
		t.Errorf("editing verification after send-off: %d, want 409", rec.Code)
	}
}

// The trip view must carry what the review screens read. These fields exist
// only because a screen shows them, and a screen that reads a key the server
// never sends renders a blank cell rather than an error — the failure mode that
// keeps shipping. So the contract is pinned here rather than trusted.
func TestTripViewCarriesVerificationAndTripTimes(t *testing.T) {
	e := newEnv(t)
	day := "2026-12-11"
	dispatchID, _, _, _ := e.confirmedDispatchDraft(t, day)

	// Every line must REPORT verifiedAt even when it is null: the admin's
	// "3 of 5 never scanned" banner counts on the key existing, and a screen
	// reading a key the server never sends renders a blank cell rather than an
	// error — the failure mode that keeps shipping.
	_, before := e.call(t, rbac.RoleSupervisor, http.MethodGet, "/dispatches/"+dispatchID+"/trip", nil, "")
	lines, _ := before["lines"].([]any)
	if len(lines) == 0 {
		t.Fatal("trip has no lines to verify")
	}
	for _, l := range lines {
		m := l.(map[string]any)
		if _, ok := m["verifiedAt"]; !ok {
			t.Fatalf("trip line is missing verifiedAt: %v", m)
		}
		if m["verifiedAt"] != nil {
			t.Fatalf("line %v starts excused", m["id"])
		}
		if _, ok := m["verifyReason"]; !ok {
			t.Fatalf("trip line is missing verifyReason: %v", m)
		}
	}

	// Excuse ONE line without a scan; the rest are scanned normally.
	excusedID := lines[0].(map[string]any)["id"].(string)
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost,
		"/dispatch-lines/"+excusedID+"/verify",
		map[string]any{"reason": "label soaked through"}, ""); rec.Code != http.StatusOK {
		t.Fatalf("excusing an unscanned line: %d", rec.Code)
	}

	_, after := e.call(t, rbac.RoleSupervisor, http.MethodGet, "/dispatches/"+dispatchID+"/trip", nil, "")
	people, _ := after["people"].(map[string]any)
	for _, l := range after["lines"].([]any) {
		m := l.(map[string]any)
		if m["id"] != excusedID {
			// A scanned line carries no excuse, and should not pretend to.
			if m["verifiedAt"] != nil {
				t.Errorf("line %v was scanned yet reports an excuse", m["id"])
			}
			continue
		}
		if m["verifiedAt"] == nil {
			t.Errorf("the excused line reports no decision")
			continue
		}
		if m["verifyReason"] != "label soaked through" {
			t.Errorf("the reason was not carried: %v", m["verifyReason"])
		}
		by, _ := m["verifiedById"].(string)
		if by == "" {
			t.Errorf("excused with nobody recorded")
			continue
		}
		// The id is only useful if the same response can name it — otherwise
		// the screen shows a UUID where a person's name belongs.
		if _, ok := people[by]; !ok {
			t.Errorf("decider %s is not in people: %v", by, people)
		}
	}

	// The remaining lines still need scanning before it can go.
	e.clearTripForDeparture(t, dispatchID)
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/dispatches/"+dispatchID+"/confirm", nil, ""); rec.Code != http.StatusOK {
		t.Fatalf("confirm after clearing every line: %d %s", rec.Code, rec.Body.String())
	}

	// Request #10: departure and return are the driver's own, and reach the
	// same trip view the admin reads.
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/dispatches/"+dispatchID+"/depart", nil, ""); rec.Code != http.StatusOK {
		t.Fatalf("depart: %d %s", rec.Code, rec.Body.String())
	}
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/dispatches/"+dispatchID+"/return", nil, ""); rec.Code != http.StatusOK {
		t.Fatalf("return: %d %s", rec.Code, rec.Body.String())
	}
	_, driven := e.call(t, rbac.RoleSupervisor, http.MethodGet, "/dispatches/"+dispatchID+"/trip", nil, "")
	if driven["departedAt"] == nil || driven["returnedAt"] == nil {
		t.Fatalf("trip times missing from the trip view: departedAt=%v returnedAt=%v",
			driven["departedAt"], driven["returnedAt"])
	}
}
