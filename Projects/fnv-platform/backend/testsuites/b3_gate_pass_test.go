package testsuites

// The Gate Pass, end to end.
//
// Receiving used to be three documents; it is now one act by the gatekeeper.
// These tests hold the four rules that make it safe, because every one of them
// is invisible in a green build:
//
//   - good stock enters immediately, so packing can use it
//   - a discrepancy raises a ticket and does NOT stop the next line
//   - the vendor is credited for what ARRIVED, never for what was claimed
//   - whoever bought it may not receive it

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

// buyFrom records a purchase as the Supervisor and returns its line ids.
func (e *env) buyFrom(t *testing.T, day, vendorID, itemID, qty, uom, rate string) string {
	t.Helper()
	line := map[string]any{"itemId": itemID, "qty": qty, "rate": rate}
	if uom != "" {
		line["uom"] = uom
	}
	rec, body := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/purchases", map[string]any{
		"fulfilmentDate": day, "vendorId": vendorID,
		"lines": []map[string]any{line},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("purchase: %d %s", rec.Code, rec.Body.String())
	}
	return body["lineIds"].([]any)[0].(string)
}

// gateReceive receives a purchase line as the Gatekeeper.
func (e *env) gateReceive(t *testing.T, lineID string, fields map[string]string) (int, map[string]any) {
	t.Helper()
	return e.callMultipart(t, rbac.RoleGatekeeper, "/gate-pass/"+lineID, fields)
}

// TestGatePassEntersStockAndCreditsWhatArrived is the happy path, and the two
// numbers that matter: stock in, money owed.
func TestGatePassEntersStockAndCreditsWhatArrived(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)
	day := "2027-06-01"

	_, vBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Gate Mandi", "type": "mandi", "phone": "9555560001"}, "")
	vendorID := vBody["id"].(string)
	lineID := e.buyFrom(t, day, vendorID, appleID, "100", "", "30")

	// It appears on the gatekeeper's list, with what to expect.
	rec, body := e.call(t, rbac.RoleGatekeeper, http.MethodGet, "/gate-pass?date="+day, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("awaiting list: %d %s", rec.Code, rec.Body.String())
	}
	rows := body["awaiting"].([]any)
	if len(rows) != 1 {
		t.Fatalf("want 1 delivery awaiting, got %d", len(rows))
	}
	if got := rows[0].(map[string]any)["expectedQty"]; got != "100" {
		t.Errorf("expected qty on the list = %v, want 100", got)
	}

	// 90 arrived, all good.
	code, resp := e.gateReceive(t, lineID, map[string]string{"receivedQty": "90"})
	if code != http.StatusCreated {
		t.Fatalf("gate pass: %d %v", code, resp)
	}
	if got := resp["enteredStock"]; got != "90" {
		t.Errorf("entered stock = %v, want 90", got)
	}
	// The vendor is owed for what ARRIVED — 90 x 30. Crediting the claim is the
	// hole the gate exists to close.
	if got := resp["khataCredit"]; got != "2700" {
		t.Errorf("khata credit = %v, want 2700 (90 x 30, not 100 x 30)", got)
	}

	// Stock is usable immediately, without waiting for anybody.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/stock/current", nil, "")
	found := ""
	for _, s := range body["stock"].([]any) {
		m := s.(map[string]any)
		if m["itemId"] == appleID {
			found = m["total"].(string)
		}
	}
	if found != "90" {
		t.Errorf("stock on hand = %q, want 90 immediately after the gate", found)
	}

	// And it has left the awaiting list.
	rec, body = e.call(t, rbac.RoleGatekeeper, http.MethodGet, "/gate-pass?date="+day, nil, "")
	if rows := body["awaiting"].([]any); len(rows) != 0 {
		t.Errorf("a received delivery is still listed as awaiting: %d rows", len(rows))
	}
}

// TestShortAndDamagedRaisesOneTicketAndOnlyGoodStockEnters. 100 ordered, 90
// arrive, 10 of those rotten: 80 enters. Packing must never be handed produce
// somebody has already marked as rot.
func TestShortAndDamagedRaisesOneTicketAndOnlyGoodStockEnters(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)
	day := "2027-06-02"

	_, vBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Short Mandi", "type": "mandi", "phone": "9555560002"}, "")
	vendorID := vBody["id"].(string)
	lineID := e.buyFrom(t, day, vendorID, appleID, "100", "", "30")

	code, resp := e.gateReceive(t, lineID, map[string]string{
		"receivedQty": "90", "damagedQty": "10", "crateCount": "5",
		"issueKind": "damaged", "remarks": "bottom layer crushed",
	})
	if code != http.StatusCreated {
		t.Fatalf("gate pass: %d %v", code, resp)
	}
	if got := resp["enteredStock"]; got != "80" {
		t.Fatalf("entered stock = %v, want 80 (90 arrived less 10 rotten)", got)
	}
	if resp["ticketId"] == nil {
		t.Fatal("a short AND damaged delivery raised no ticket")
	}

	// The ticket carries everything the Admin needs to decide without hunting.
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/goods-in-tickets?status=open", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("tickets: %d %s", rec.Code, rec.Body.String())
	}
	tickets := body["tickets"].([]any)
	if len(tickets) != 1 {
		t.Fatalf("want 1 open ticket, got %d", len(tickets))
	}
	tk := tickets[0].(map[string]any)
	for field, want := range map[string]string{
		"expectedQty": "100", "receivedQty": "90", "damagedQty": "10",
		"difference": "-20", "kind": "damaged", "remarks": "bottom layer crushed",
	} {
		if got, _ := tk[field].(string); got != want {
			t.Errorf("ticket %s = %q, want %q", field, got, want)
		}
	}
	if tk["vendorName"] != "Short Mandi" || tk["nameEn"] != "Apple" {
		t.Errorf("ticket must name the vendor and item, got %v / %v", tk["vendorName"], tk["nameEn"])
	}
}

// TestADiscrepancyDoesNotBlockTheNextDelivery — the gatekeeper marks it and
// carries on. A gate that stops dead on the first short pallet is a gate people
// stop using.
func TestADiscrepancyDoesNotBlockTheNextDelivery(t *testing.T) {
	e := newEnv(t)
	appleID, beansID, _ := e.seedCatalog(t)
	day := "2027-06-03"

	_, vBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Two Line Mandi", "type": "mandi", "phone": "9555560003"}, "")
	vendorID := vBody["id"].(string)
	first := e.buyFrom(t, day, vendorID, appleID, "50", "", "30")
	second := e.buyFrom(t, day, vendorID, beansID, "20", "", "25")

	if code, resp := e.gateReceive(t, first, map[string]string{"receivedQty": "30"}); code != http.StatusCreated {
		t.Fatalf("short delivery must still be received: %d %v", code, resp)
	}
	// The very next line goes through untouched.
	code, resp := e.gateReceive(t, second, map[string]string{"receivedQty": "20"})
	if code != http.StatusCreated {
		t.Fatalf("the next delivery was blocked by the previous discrepancy: %d %v", code, resp)
	}
	if resp["ticketId"] != nil {
		t.Error("a delivery that matched raised a ticket")
	}
}

// TestBuyerCannotReceiveTheirOwnPurchase — the rule request #6 exists for.
func TestBuyerCannotReceiveTheirOwnPurchase(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)
	day := "2027-06-04"

	_, vBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Self Mandi", "type": "mandi", "phone": "9555560004"}, "")
	lineID := e.buyFrom(t, day, vBody["id"].(string), appleID, "40", "", "30")

	// The Supervisor recorded it, so the Supervisor may not receive it.
	code, resp := e.callMultipart(t, rbac.RoleSupervisor, "/gate-pass/"+lineID,
		map[string]string{"receivedQty": "40"})
	if code != http.StatusForbidden {
		t.Fatalf("the buyer must not receive their own purchase, got %d %v", code, resp)
	}
	if msg, _ := resp["error"].(string); !strings.Contains(msg, "someone else") {
		t.Errorf("the refusal should say who has to do it, got %q", msg)
	}
}

// TestReceivingIsRecordedOnce. A re-enterable gate lets somebody receive 90,
// see the flag, and re-receive 100 to clear it.
func TestReceivingIsRecordedOnce(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)
	day := "2027-06-05"

	_, vBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Once Mandi", "type": "mandi", "phone": "9555560005"}, "")
	lineID := e.buyFrom(t, day, vBody["id"].(string), appleID, "40", "", "30")

	if code, _ := e.gateReceive(t, lineID, map[string]string{"receivedQty": "30"}); code != http.StatusCreated {
		t.Fatal("first receipt failed")
	}
	code, resp := e.gateReceive(t, lineID, map[string]string{"receivedQty": "40"})
	if code != http.StatusConflict {
		t.Fatalf("a second receipt must be refused, got %d %v", code, resp)
	}
}

// TestRejectingADeliveryTakesTheStockAndTheMoneyBackOut.
func TestRejectingADeliveryTakesTheStockAndTheMoneyBackOut(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)
	day := "2027-06-06"

	_, vBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Reject Mandi", "type": "mandi", "phone": "9555560006"}, "")
	vendorID := vBody["id"].(string)
	lineID := e.buyFrom(t, day, vendorID, appleID, "50", "", "30")

	code, resp := e.gateReceive(t, lineID, map[string]string{
		"receivedQty": "50", "issueKind": "quality", "remarks": "all soft",
	})
	if code != http.StatusCreated {
		t.Fatalf("gate pass: %d %v", code, resp)
	}
	ticketID := resp["ticketId"].(string)

	// Before: 50 in stock, 1500 owed.
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/vendors/"+vendorID+"/khata", nil, "")
	if got := body["balance"].(string); got != "1500" {
		t.Fatalf("khata before the decision = %q, want 1500", got)
	}

	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/goods-in-tickets/"+ticketID+"/decide",
		map[string]any{"decision": "reject_delivery", "note": "sent back with the driver"}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("decide: %d %s", rec.Code, rec.Body.String())
	}
	if got := body["stockReversed"]; got != "50" {
		t.Errorf("stock reversed = %v, want 50", got)
	}

	// After: the goods are gone and so is the debt.
	_, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/vendors/"+vendorID+"/khata", nil, "")
	if got := body["balance"].(string); got != "0" {
		t.Errorf("khata after rejection = %q, want 0 — we do not owe for goods we sent back", got)
	}
	_, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/stock/current", nil, "")
	for _, s := range body["stock"].([]any) {
		m := s.(map[string]any)
		if m["itemId"] == appleID && m["total"] != "0" {
			t.Errorf("rejected goods are still in stock: %v", m["total"])
		}
	}

	// And it cannot be decided twice.
	rec, _ = e.call(t, rbac.RoleAdmin, http.MethodPost, "/goods-in-tickets/"+ticketID+"/decide",
		map[string]any{"decision": "accept_received"}, "")
	if rec.Code != http.StatusConflict {
		t.Errorf("a decided ticket must not be re-decided, got %d", rec.Code)
	}
}

// TestAcceptingAShortageMovesNothing. The gate already entered what arrived and
// credited exactly that; accepting is the Admin saying they are content.
func TestAcceptingAShortageMovesNothing(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)
	day := "2027-06-07"

	_, vBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Accept Mandi", "type": "mandi", "phone": "9555560007"}, "")
	vendorID := vBody["id"].(string)
	lineID := e.buyFrom(t, day, vendorID, appleID, "50", "", "30")

	_, resp := e.gateReceive(t, lineID, map[string]string{"receivedQty": "45"})
	ticketID := resp["ticketId"].(string)

	_, before := e.call(t, rbac.RoleAdmin, http.MethodGet, "/vendors/"+vendorID+"/khata", nil, "")
	rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/goods-in-tickets/"+ticketID+"/decide",
		map[string]any{"decision": "accept_shortage", "note": "vendor short, credited"}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("decide: %d %s", rec.Code, rec.Body.String())
	}
	_, after := e.call(t, rbac.RoleAdmin, http.MethodGet, "/vendors/"+vendorID+"/khata", nil, "")
	if before["balance"] != after["balance"] {
		t.Errorf("accepting a shortage moved the khata from %v to %v — it should already have been right",
			before["balance"], after["balance"])
	}
}

// TestGatekeeperCannotDecideTheirOwnTicket. Recording what happened and judging
// it are different jobs.
func TestGatekeeperCannotDecideTheirOwnTicket(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)
	day := "2027-06-08"

	_, vBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Judge Mandi", "type": "mandi", "phone": "9555560008"}, "")
	lineID := e.buyFrom(t, day, vBody["id"].(string), appleID, "50", "", "30")
	_, resp := e.gateReceive(t, lineID, map[string]string{"receivedQty": "40"})
	ticketID := resp["ticketId"].(string)

	rec, _ := e.call(t, rbac.RoleGatekeeper, http.MethodPost, "/goods-in-tickets/"+ticketID+"/decide",
		map[string]any{"decision": "accept_shortage"}, "")
	if rec.Code != http.StatusForbidden {
		t.Fatalf("a gatekeeper must not decide their own ticket, got %d", rec.Code)
	}
}

// TestReceivingCountsInThePurchaseUnit. An order bought by the piece is counted
// in pieces and converted once, on the way to the ledger.
func TestReceivingCountsInThePurchaseUnit(t *testing.T) {
	e := newEnv(t)
	day := "2027-06-09"

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "GATE-BOX", "nameEn": "Boxed Produce", "baseUom": "kg",
		"uomConversions": map[string]any{"box": 10},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("item: %d %s", rec.Code, rec.Body.String())
	}
	itemID := body["id"].(string)

	_, vBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Box Mandi", "type": "mandi", "phone": "9555560009"}, "")
	// Bought as 5 boxes. purchase_lines stores the CONVERTED pair (50 kg) for
	// the ledger and the entered pair (5 box) alongside it, because five boxes
	// are what comes off the lorry and what the vendor's docket says. Counting
	// fifty kilos against a docket saying five boxes is the miscount the gate
	// exists to catch.
	lineID := e.buyFrom(t, day, vBody["id"].(string), itemID, "5", "box", "200")

	rec2, body2 := e.call(t, rbac.RoleGatekeeper, http.MethodGet, "/gate-pass?date="+day, nil, "")
	if rec2.Code != http.StatusOK {
		t.Fatalf("awaiting: %d", rec2.Code)
	}
	row := body2["awaiting"].([]any)[0].(map[string]any)
	if row["expectedQty"] != "5" || row["uom"] != "box" {
		t.Fatalf("the gate should count what arrives (5 box), got %v %v", row["expectedQty"], row["uom"])
	}

	// The gatekeeper counts BOXES; stock is still kilos. The conversion happens
	// once, here, on the way to the ledger.
	code, resp := e.gateReceive(t, lineID, map[string]string{"receivedQty": "5"})
	if code != http.StatusCreated {
		t.Fatalf("gate pass: %d %v", code, resp)
	}
	if resp["enteredStock"] != "50" {
		t.Errorf("entered stock = %v, want 50 kg from 5 boxes", resp["enteredStock"])
	}
}

// A short delivery counted in boxes must reach the ledger in kilos, and the
// damaged figure with it — that figure sits beside qty under a single base-unit
// `uom` column, so leaving it in boxes would file "1 box" as "1 kg".
func TestGateDamageInThePurchaseUnitConvertsToStock(t *testing.T) {
	e := newEnv(t)
	day := "2027-06-11"

	_, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "GATE-BOX2", "nameEn": "Boxed Two", "baseUom": "kg",
		"uomConversions": map[string]any{"box": 10},
	}, "")
	itemID := body["id"].(string)
	_, vBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Box Mandi Two", "type": "mandi", "phone": "9555560011"}, "")
	lineID := e.buyFrom(t, day, vBody["id"].(string), itemID, "5", "box", "200")

	// Five boxes arrived, one of them damaged: four good boxes = 40 kg.
	code, resp := e.gateReceive(t, lineID,
		map[string]string{"receivedQty": "5", "damagedQty": "1"})
	if code != http.StatusCreated {
		t.Fatalf("gate pass: %d %v", code, resp)
	}
	if resp["enteredStock"] != "40" {
		t.Errorf("entered stock = %v, want 40 kg (4 good boxes)", resp["enteredStock"])
	}
}

// callMultipart posts a form-encoded body as the given role. The gate pass is
// multipart because the photographs ride with the count.
func (e *env) callMultipart(t *testing.T, role, path string, fields map[string]string) (int, map[string]any) {
	t.Helper()
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	for k, v := range fields {
		_ = mw.WriteField(k, v)
	}
	_ = mw.Close()

	req := httptest.NewRequest(http.MethodPost, "/api/v1"+path, &body)
	req.Header.Set("Authorization", "Bearer "+e.tokens[role])
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set(idem.Header, uuid.NewString())
	rec := httptest.NewRecorder()
	e.handler.ServeHTTP(rec, req)
	var parsed map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &parsed)
	return rec.Code, parsed
}
