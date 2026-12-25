package testsuites

// Buying in the unit the channel ordered in, decided from quarantine.
//
// The client's report: "items that are in piece, or their respective UOM in the
// indent, are converted to kg when we open the purchase list". On their data 70
// of 72 mappings had no purchase unit at all, which means the item's own unit —
// kilos for every product they sell — so an order counted in pieces reached the
// buyer as a weight.
//
// The cause was not the conversion logic, which has handled per-channel units
// since ADR 0007 rev 2. It was that the QUARANTINE screen, where the mapping
// actually gets done, had no control for the unit: it could only ask how many
// kilos a pack weighs. These tests hold the server end of that contract.

import (
	"net/http"
	"strings"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// TestQuarantineResolveHonoursThePurchaseUnit maps a piece-ordered SKU onto a
// kg item and asserts the demand reaches the buy list as PIECES.
func TestQuarantineResolveHonoursThePurchaseUnit(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)
	day := "2027-01-11"

	// The marketplace orders 4 packs, each of 5 pieces. Nothing in the file
	// says what a piece weighs, which is exactly why it quarantines.
	rows := [][]any{indentHeader, {"JBP-01", "BLK-BETEL", "Betel Leaves(Pack)", 4, "5 pieces", 30}}
	rec, body := e.importIndent(t, blinkit, day, "", false, rows)
	if rec.Code != http.StatusCreated {
		t.Fatalf("import: %d %s", rec.Code, rec.Body.String())
	}
	rowID := e.openQuarantineRow(t, body["indentId"].(string))
	if rowID == "" {
		t.Fatal("a UOM that states no weight must quarantine")
	}

	// Bought by the piece: one ordered "5 pieces" pack IS 5 pieces.
	rec, _ = e.call(t, rbac.RoleAdmin, http.MethodPost, "/quarantine/"+rowID+"/resolve",
		map[string]any{
			"newItem":     map[string]any{"productCode": "BETEL-LEAVES", "nameEn": "Betel Leaves"},
			"purchaseUom": "piece",
			"packKg":      5,
		}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("resolve in pieces: %d %s", rec.Code, rec.Body.String())
	}

	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/purchase-plans/"+day, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("plan: %d %s", rec.Code, rec.Body.String())
	}
	lines, _ := body["lines"].([]any)
	var found map[string]any
	for _, l := range lines {
		m := l.(map[string]any)
		if m["nameEn"] == "Betel Leaves" {
			found = m
		}
	}
	if found == nil {
		t.Fatalf("the resolved demand never reached the buy list: %v", lines)
	}
	// THE assertion. Before the fix this said "kg", and the number was a weight
	// nobody had measured.
	if got, _ := found["baseUom"].(string); got != "piece" {
		t.Errorf("buy line unit = %q, want piece — the order was counted, not weighed", got)
	}
	// 4 packs x 5 pieces = 20 pieces, before buffer/wastage.
	if got, _ := found["computedQty"].(string); !strings.HasPrefix(got, "20") {
		t.Errorf("buy line qty = %q, want 20 pieces (4 packs x 5)", got)
	}
}

// TestPurchaseUnitWithoutAPackSizeIsRefused guards the failure that would be
// worst: a quantity converted into kilos and then LABELLED as pieces. The
// item's own conversion map is denominated in its base unit, so it cannot
// answer "how many pieces" — only the operator can.
func TestPurchaseUnitWithoutAPackSizeIsRefused(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)
	day := "2027-01-12"

	rows := [][]any{indentHeader, {"JBP-01", "BLK-COUNT", "Mystery Bunch", 3, "2 units", 20}}
	rec, body := e.importIndent(t, blinkit, day, "", false, rows)
	if rec.Code != http.StatusCreated {
		t.Fatalf("import: %d", rec.Code)
	}
	rowID := e.openQuarantineRow(t, body["indentId"].(string))

	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/quarantine/"+rowID+"/resolve",
		map[string]any{
			"newItem":     map[string]any{"productCode": "MYSTERY-BUNCH", "nameEn": "Mystery Bunch"},
			"purchaseUom": "piece",
			// no packKg
		}, "")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("buying in a non-base unit with no pack size must be refused, got %d %s",
			rec.Code, rec.Body.String())
	}
	msg, _ := body["error"].(string)
	if msg == "" {
		msg, _ = body["message"].(string)
	}
	if !strings.Contains(msg, "piece") {
		t.Errorf("the refusal should name the unit it needs a count for, got %q", msg)
	}
}

// TestNoPurchaseUnitStillBuysInTheItemsOwnUnit — the default must not change.
// Most produce is ordered and bought by weight, and this is the path all the
// existing mappings take.
func TestNoPurchaseUnitStillBuysInTheItemsOwnUnit(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)
	day := "2027-01-13"

	rows := [][]any{indentHeader, {"JBP-01", "BLK-SPINACH", "Spinach", 6, "100gm", 15}}
	rec, body := e.importIndent(t, blinkit, day, "", false, rows)
	if rec.Code != http.StatusCreated {
		t.Fatalf("import: %d", rec.Code)
	}
	rowID := e.openQuarantineRow(t, body["indentId"].(string))

	rec, _ = e.call(t, rbac.RoleAdmin, http.MethodPost, "/quarantine/"+rowID+"/resolve",
		map[string]any{
			"newItem": map[string]any{"productCode": "SPINACH", "nameEn": "Spinach"},
			"packKg":  0.1,
		}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("resolve without a unit choice: %d %s", rec.Code, rec.Body.String())
	}

	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/purchase-plans/"+day, nil, "")
	for _, l := range body["lines"].([]any) {
		m := l.(map[string]any)
		if m["nameEn"] == "Spinach" {
			if got, _ := m["baseUom"].(string); got != "kg" {
				t.Errorf("with no unit chosen the buy line should use the item's own unit, got %q", got)
			}
			return
		}
	}
	t.Fatal("spinach never reached the buy list")
}
