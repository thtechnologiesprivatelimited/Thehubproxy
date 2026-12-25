package testsuites

// Correcting an imported order line.
//
// An imported order used to be immutable — the only levers were re-importing
// the whole day or resolving quarantine — which leaves nowhere to go when a
// marketplace sends 8510 where it meant 85, when a line matched the wrong
// product, or when an order is cancelled after the file landed.
//
// The assertion these tests keep honest is not that the row changed. It is that
// everything derived from it changed WITH it: an order line edited without the
// day's buy list following would leave the two screens disagreeing, with the
// operator no way to tell which one to believe.

import (
	"net/http"
	"strconv"
	"strings"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// firstOrderLine returns the id of a line on the day, and the item it is for.
func (e *env) firstOrderLine(t *testing.T, date string) (lineID, itemID string) {
	t.Helper()
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/requirements/lines?date="+date, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("requirement lines: %d %s", rec.Code, rec.Body.String())
	}
	rows, _ := body["lines"].([]any)
	if len(rows) == 0 {
		t.Fatalf("no order lines on %s", date)
	}
	m := rows[0].(map[string]any)
	id, _ := m["id"].(string)
	item, _ := m["itemId"].(string)
	return id, item
}

// planQtyFor returns the day's computed buy quantity for an item, or "".
func (e *env) planQtyFor(t *testing.T, date, itemID string) string {
	t.Helper()
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/purchase-plans/"+date, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("plan: %d", rec.Code)
	}
	for _, l := range body["lines"].([]any) {
		m := l.(map[string]any)
		if m["itemId"] == itemID {
			s, _ := m["computedQty"].(string)
			return s
		}
	}
	return ""
}

// TestEditingAnOrderQuantityRebuildsTheBuyList is the whole point: the number a
// buyer is handed has to follow the correction.
func TestEditingAnOrderQuantityRebuildsTheBuyList(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)
	day := "2027-04-01"

	// The marketplace's file says 8510 where it meant 85 — the client's own
	// bottle-gourd case, in miniature.
	rows := [][]any{indentHeader, {"JBP-01", "BLK-APL", "Apple", 8510, "kg", 30}}
	if rec, _ := e.importIndent(t, blinkit, day, "", false, rows); rec.Code != http.StatusCreated {
		t.Fatalf("import: %d", rec.Code)
	}
	lineID, itemID := e.firstOrderLine(t, day)

	was := e.planQtyFor(t, day, itemID)
	if was == "" || strings.HasPrefix(was, "85.") {
		t.Fatalf("expected the wrong figure on the buy list first, got %q", was)
	}

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPatch, "/order-lines/"+lineID,
		map[string]any{"orderedQty": "85"}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("edit qty: %d %s", rec.Code, rec.Body.String())
	}
	if got, _ := body["orderedQty"].(string); got != "85" {
		t.Errorf("orderedQty = %q, want 85", got)
	}

	// THE assertion. Editing the order without rebuilding would leave this at
	// the old figure and nothing on screen would say so.
	now := e.planQtyFor(t, day, itemID)
	if now == was {
		t.Fatalf("the buy list still says %q — the order changed and the plan did not", now)
	}
	// A range, not an exact figure: 85 kg picks up this item's 5% buffer and
	// 10% wastage and is then rounded UP to whole 20 kg crates (97.75 -> 100).
	// Asserting 100 exactly would pin the test to the crate rule rather than to
	// the thing being tested, which is that the plan followed the correction.
	nowF, err := strconv.ParseFloat(now, 64)
	if err != nil {
		t.Fatalf("buy list quantity %q is not a number", now)
	}
	if nowF < 85 || nowF > 200 {
		t.Errorf("buy list = %q, expected it to follow 85 kg (plus buffer, wastage and crate rounding)", now)
	}
}

// TestDeletingAnOrderLineRemovesItsDemand — a cancellation after the file
// landed.
func TestDeletingAnOrderLineRemovesItsDemand(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)
	day := "2027-04-02"

	rows := [][]any{indentHeader, {"JBP-01", "BLK-APL", "Apple", 40, "kg", 30}}
	if rec, _ := e.importIndent(t, blinkit, day, "", false, rows); rec.Code != http.StatusCreated {
		t.Fatalf("import: %d", rec.Code)
	}
	lineID, itemID := e.firstOrderLine(t, day)
	if e.planQtyFor(t, day, itemID) == "" {
		t.Fatal("the item never reached the buy list to begin with")
	}

	rec, _ := e.call(t, rbac.RoleAdmin, http.MethodDelete, "/order-lines/"+lineID, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("delete: %d %s", rec.Code, rec.Body.String())
	}
	if left := e.planQtyFor(t, day, itemID); left != "" {
		t.Errorf("the cancelled order is still on the buy list as %q", left)
	}
}

// TestRepointingALineSaysTheMappingIsUnchanged. Re-pointing one line is a
// correction to today's order; the channel code stays mapped where it was, so
// tomorrow's file lands in the same place. Silence about that would be a trap.
func TestRepointingALineSaysTheMappingIsUnchanged(t *testing.T) {
	e := newEnv(t)
	_, beansID, blinkit := e.seedCatalog(t)
	day := "2027-04-03"

	rows := [][]any{indentHeader, {"JBP-01", "BLK-APL", "Apple", 40, "kg", 30}}
	if rec, _ := e.importIndent(t, blinkit, day, "", false, rows); rec.Code != http.StatusCreated {
		t.Fatalf("import: %d", rec.Code)
	}
	lineID, appleID := e.firstOrderLine(t, day)

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPatch, "/order-lines/"+lineID,
		map[string]any{"itemId": beansID}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("re-point: %d %s", rec.Code, rec.Body.String())
	}
	notes, _ := body["notes"].([]any)
	joined := ""
	for _, n := range notes {
		s, _ := n.(string)
		joined += s + " "
	}
	if !strings.Contains(joined, "still mapped") {
		t.Errorf("the response must say the CODE is still mapped elsewhere, got %q", joined)
	}

	// The demand moved.
	if e.planQtyFor(t, day, appleID) != "" {
		t.Error("the old item still carries the demand")
	}
	if e.planQtyFor(t, day, beansID) == "" {
		t.Error("the new item did not pick the demand up")
	}
}

// TestOrderEditRefusedOnAClosedDay. Closing is where the day's numbers become
// what the invoices and reports were built from.
func TestOrderEditRefusedOnAClosedDay(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)
	day := "2027-04-04"

	rows := [][]any{indentHeader, {"JBP-01", "BLK-APL", "Apple", 40, "kg", 30}}
	if rec, _ := e.importIndent(t, blinkit, day, "", false, rows); rec.Code != http.StatusCreated {
		t.Fatalf("import: %d", rec.Code)
	}
	lineID, _ := e.firstOrderLine(t, day)

	// Fatal, not Skip: a skip here would quietly retire the only coverage the
	// closed-day guard has, and nobody would notice until an edit rewrote a day
	// somebody had already invoiced.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/days/"+day+"/close", map[string]any{}, ""); rec.Code != http.StatusOK {
		t.Fatalf("could not close the day: %d %s", rec.Code, rec.Body.String())
	}
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPatch, "/order-lines/"+lineID,
		map[string]any{"orderedQty": "10"}, "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("editing a closed day must be refused, got %d %s", rec.Code, rec.Body.String())
	}
	if msg, _ := body["error"].(string); !strings.Contains(msg, "closed") {
		t.Errorf("the refusal should say the day is closed, got %q", msg)
	}
}

// TestProductCodeIsEditableAndUnique — renaming a product code moves nothing
// (everything references the item by id), but two items cannot share one.
func TestProductCodeIsEditableAndUnique(t *testing.T) {
	e := newEnv(t)
	appleID, beansID, _ := e.seedCatalog(t)

	rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch, "/items/"+appleID,
		map[string]any{"productCode": "APPLE-RENAMED"}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("product code should be editable, got %d %s", rec.Code, rec.Body.String())
	}

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPatch, "/items/"+beansID,
		map[string]any{"productCode": "APPLE-RENAMED"}, "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("a duplicate product code must 409, got %d %s", rec.Code, rec.Body.String())
	}
	if msg, _ := body["error"].(string); !strings.Contains(msg, "product code") {
		t.Errorf("the refusal should name the field, got %q", msg)
	}
}

// TestBaseUomStaysUneditableOnceUsed. The base unit anchors every stored
// quantity: flipping an item from kg to piece would reinterpret its whole
// ledger, khata and report history without a single number changing.
//
// This used to refuse unconditionally, which also blocked correcting an item
// that had never been used — and because the Quarantine screen created every
// item at the 'kg' default without asking, produce traded by the piece was
// stuck in kilos with no way out but a duplicate and a merge. The invariant
// above is unchanged; it is now enforced against items that actually carry
// quantities. The full matrix lives in b2_base_unit_test.go.
func TestBaseUomStaysUneditableOnceUsed(t *testing.T) {
	e := newEnv(t)
	appleID, _, blinkit := e.seedCatalog(t)

	// Give the item the history the rule exists to protect.
	if rec, _ := e.importIndent(t, blinkit, "2027-04-01", "", false, [][]any{
		indentHeader,
		{"JBP-01", "BLK-APL", "Apple", 12, "kg", 60},
	}); rec.Code != http.StatusOK && rec.Code != http.StatusCreated {
		t.Fatalf("import failed")
	}

	rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch, "/items/"+appleID,
		map[string]any{"baseUom": "piece"}, "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("baseUom must stay uneditable once quantities exist, got %d %s", rec.Code, rec.Body.String())
	}
}
