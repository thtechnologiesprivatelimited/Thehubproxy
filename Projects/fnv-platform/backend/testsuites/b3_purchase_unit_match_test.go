package testsuites

// A purchase credits the buy line it was actually bought against.
//
// One product can appear on the buying list twice — 3 pieces for one channel,
// 2 kg for another (ADR 0007 rev 2). The buyer's phone now shows those as one
// product with two lines, and each is a separate errand at the mandi.
//
// Which means the unit has to travel with the purchase. If it does not, buying
// the pieces marks the kilos bought, the piece line never clears, and the buyer
// either buys it twice or goes home with it undone. Neither shows up as an
// error anywhere — the numbers just quietly stop meaning what they say.

import (
	"net/http"
	"strings"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// progressLine finds the buyer's row for an item in a given unit.
func (e *env) progressLine(t *testing.T, date, itemID, unit string) map[string]any {
	t.Helper()
	rec, body := e.call(t, rbac.RoleSupervisor, http.MethodGet, "/purchases/progress?date="+date, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("progress: %d %s", rec.Code, rec.Body.String())
	}
	for _, p := range body["progress"].([]any) {
		m := p.(map[string]any)
		if m["itemId"] == itemID && m["baseUom"] == unit {
			return m
		}
	}
	return nil
}

// TestBuyingInPiecesDoesNotClearTheKgLine is the assertion that matters.
func TestBuyingInPiecesDoesNotClearTheKgLine(t *testing.T) {
	e := newEnv(t)
	appleID, _, blinkit := e.seedCatalog(t)
	flipkart := e.channelID(t, "FLIPKART")
	day := "2027-05-01"

	// Flipkart counts the same apple in pieces: 4 packs of 5 = 20 pieces.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items/"+appleID+"/channel-links",
		map[string]any{"channelId": flipkart, "channelCode": "FLP-APL-PC",
			"purchaseUom": "piece", "packQty": "5"}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("flipkart piece link: %d", rec.Code)
	}
	e.call(t, rbac.RoleAdmin, http.MethodPost, "/channels/"+flipkart+"/stores",
		map[string]any{"storeCode": "JBP-P1", "name": "Piece Store"}, "")

	// Blinkit orders 40 kg; Flipkart orders 4 packs of 5 pieces.
	if rec, _ := e.importIndent(t, blinkit, day, "", false,
		[][]any{indentHeader, {"JBP-01", "BLK-APL", "Apple", 40, "kg", 30}}); rec.Code != http.StatusCreated {
		t.Fatalf("blinkit import: %d", rec.Code)
	}
	if rec, _ := e.importIndent(t, flipkart, day, "", false,
		[][]any{indentHeader, {"JBP-P1", "FLP-APL-PC", "Apple", 4, "1 unit", 12}}); rec.Code != http.StatusCreated {
		t.Fatalf("flipkart import: %d", rec.Code)
	}
	e.releaseDay(t, day)

	kg := e.progressLine(t, day, appleID, "kg")
	pc := e.progressLine(t, day, appleID, "piece")
	if kg == nil || pc == nil {
		t.Fatalf("expected the item on the buy list in BOTH units, got kg=%v piece=%v", kg, pc)
	}
	kgBefore := kg["remaining"].(string)

	// Buy the pieces — and only the pieces.
	_, vBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Piece Mandi", "type": "mandi", "phone": "9555512345"}, "")
	rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/purchases", map[string]any{
		"fulfilmentDate": day, "vendorId": vBody["id"].(string),
		"lines": []map[string]any{
			{"itemId": appleID, "qty": "20", "uom": "piece", "rate": "12"},
		},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("purchase in pieces: %d %s", rec.Code, rec.Body.String())
	}

	pcAfter := e.progressLine(t, day, appleID, "piece")
	if pcAfter == nil {
		t.Fatal("the piece line vanished from the buy list")
	}
	if got := pcAfter["purchased"].(string); got != "20" {
		t.Errorf("piece line purchased = %q, want 20 — the buy did not credit the line it was made against", got)
	}

	// THE assertion: the kilos are untouched. Crediting them here is how a
	// buyer ends up thinking the weight is done when nobody has bought any.
	kgAfter := e.progressLine(t, day, appleID, "kg")
	if kgAfter == nil {
		t.Fatal("the kg line vanished from the buy list")
	}
	if got := kgAfter["remaining"].(string); got != kgBefore {
		t.Errorf("kg line remaining moved from %q to %q — a purchase in pieces cleared the weight",
			kgBefore, got)
	}
	if got := kgAfter["purchased"].(string); got != "0" {
		t.Errorf("kg line shows %q purchased after a purchase made in pieces", got)
	}
}

// TestBuyingByTheCrateStillCreditsTheBuyList guards a regression this file's
// own change could introduce.
//
// A crate purchase converts to kilos at entry — the buyer counts crates, the
// ledger holds weight — but the line is LABELLED "crate". Matching a purchase
// to a buy line by unit therefore compares "crate" against "kg" and finds
// nothing, so the buyer's remaining figure would never move no matter how much
// they bought. Before per-unit matching this could not happen, because a
// purchase credited its item regardless of unit.
func TestBuyingByTheCrateStillCreditsTheBuyList(t *testing.T) {
	e := newEnv(t)
	appleID, _, blinkit := e.seedCatalog(t)
	day := "2027-05-02"

	if rec, _ := e.importIndent(t, blinkit, day, "", false,
		[][]any{indentHeader, {"JBP-01", "BLK-APL", "Apple", 100, "kg", 30}}); rec.Code != http.StatusCreated {
		t.Fatalf("import: %d", rec.Code)
	}
	e.releaseDay(t, day)

	_, vBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Crate Mandi", "type": "mandi", "phone": "9555554321"}, "")
	// 3 crates of 20 kg = 60 kg.
	rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/purchases", map[string]any{
		"fulfilmentDate": day, "vendorId": vBody["id"].(string),
		"lines": []map[string]any{
			{"itemId": appleID, "qty": "3", "uom": "crate", "rate": "30", "cratesTaken": 3},
		},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("crate purchase: %d %s", rec.Code, rec.Body.String())
	}

	line := e.progressLine(t, day, appleID, "kg")
	if line == nil {
		t.Fatal("the apple is not on the buy list in kg")
	}
	if got := line["purchased"].(string); got != "60" {
		t.Fatalf("purchased = %q, want 60 — a crate purchase must credit the kg buy line it was made against", got)
	}
}

// TestBuyingInAnyConfiguredUnit — the buying list is written in the customer's
// units, and the vendor sells in their own. A purchase list asking for 100 kg
// of onion is satisfied by four sacks, and the buyer should record the sacks.
func TestBuyingInAnyConfiguredUnit(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)
	day := "2027-05-03"

	// An onion sold by the sack (25 kg) and the bag (5 kg).
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "ONION-SACK", "nameEn": "Onion", "baseUom": "kg",
		"uomConversions": map[string]any{"sack": 25, "bag": 5},
		"channelLinks":   []map[string]any{{"channelId": blinkit, "channelCode": "BLK-ONION"}},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("onion: %d %s", rec.Code, rec.Body.String())
	}
	onionID := body["id"].(string)

	if rec, _ := e.importIndent(t, blinkit, day, "", false,
		[][]any{indentHeader, {"JBP-01", "BLK-ONION", "Onion", 100, "kg", 20}}); rec.Code != http.StatusCreated {
		t.Fatalf("import: %d", rec.Code)
	}
	e.releaseDay(t, day)

	_, vBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Sack Mandi", "type": "mandi", "phone": "9555599887"}, "")
	vendorID := vBody["id"].(string)

	// Three sacks (75 kg) and two bags (10 kg) — two purchases, two units, one
	// item. Both must land on the same kg buy line.
	for _, buy := range []struct {
		qty, uom string
	}{{"3", "sack"}, {"2", "bag"}} {
		rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/purchases", map[string]any{
			"fulfilmentDate": day, "vendorId": vendorID,
			"lines": []map[string]any{{"itemId": onionID, "qty": buy.qty, "uom": buy.uom, "rate": "20"}},
		}, "")
		if rec.Code != http.StatusCreated {
			t.Fatalf("buying %s %s: %d %s", buy.qty, buy.uom, rec.Code, rec.Body.String())
		}
	}

	line := e.progressLine(t, day, onionID, "kg")
	if line == nil {
		t.Fatal("the onion is not on the buy list")
	}
	// 3 x 25 + 2 x 5 = 85 kg. Every purchase preserved, each converted by its
	// own unit's factor.
	if got := line["purchased"].(string); got != "85" {
		t.Errorf("purchased = %q, want 85 kg (3 sacks of 25 + 2 bags of 5)", got)
	}
}

// TestBuyingInAnUnknownUnitIsRefused. Filing a quantity in a unit nothing can
// convert produces a number no screen can ever add up — and it would sit in the
// vendor's khata looking like a real figure.
func TestBuyingInAnUnknownUnitIsRefused(t *testing.T) {
	e := newEnv(t)
	appleID, _, blinkit := e.seedCatalog(t)
	day := "2027-05-04"

	if rec, _ := e.importIndent(t, blinkit, day, "", false,
		[][]any{indentHeader, {"JBP-01", "BLK-APL", "Apple", 40, "kg", 30}}); rec.Code != http.StatusCreated {
		t.Fatalf("import: %d", rec.Code)
	}
	_, vBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Odd Mandi", "type": "mandi", "phone": "9555577665"}, "")

	rec, body := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/purchases", map[string]any{
		"fulfilmentDate": day, "vendorId": vBody["id"].(string),
		"lines": []map[string]any{{"itemId": appleID, "qty": "2", "uom": "wheelbarrow", "rate": "30"}},
	}, "")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("an unconvertible unit must be refused, got %d %s", rec.Code, rec.Body.String())
	}
	msg, _ := body["error"].(string)
	if !strings.Contains(msg, "wheelbarrow") || !strings.Contains(msg, "conversion") {
		t.Errorf("the refusal must name the unit and what is missing, got %q", msg)
	}
}
