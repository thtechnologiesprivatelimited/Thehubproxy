package testsuites

// The item's base unit: choosing it, and correcting it before it means anything.
//
// The base unit is what every stored quantity is counted in. Two facts were in
// tension: it must never change under an item that has history, because the
// ledger would be silently reinterpreted — and it had to become changeable,
// because the Quarantine screen created every item at the 'kg' default without
// ever asking. A distributor buying dragon fruit by the piece got a kilogram
// item and no way back except a second item and a merge, which is exactly how
// duplicate items get made.

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/platform/pgtest"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

// itemBaseUOM reads the unit back off the API rather than the database, so the
// assertion is made against what the admin screen would actually show.
func (e *env) itemBaseUOM(t *testing.T, itemID string) string {
	t.Helper()
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/items", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /items: %d", rec.Code)
	}
	for _, raw := range body["items"].([]any) {
		m := raw.(map[string]any)
		if m["id"] == itemID {
			s, _ := m["baseUom"].(string)
			return s
		}
	}
	t.Fatalf("item %s not in the list", itemID)
	return ""
}

func (e *env) itemIDByCode(t *testing.T, code string) string {
	t.Helper()
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/items", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /items: %d", rec.Code)
	}
	for _, raw := range body["items"].([]any) {
		m := raw.(map[string]any)
		if m["productCode"] == code {
			return m["id"].(string)
		}
	}
	t.Fatalf("no item with product code %s", code)
	return ""
}

// TestQuarantineCreatesItemInTheChosenUnit — the fix at the point of creation,
// which is where it matters: choose right here and no correction is ever needed.
func TestQuarantineCreatesItemInTheChosenUnit(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)
	day := "2027-03-01"

	rec, body := e.importIndent(t, blinkit, day, "", false, [][]any{
		indentHeader,
		{"JBP-01", "DRAGON-1", "Dragon Fruit", 6, "", ""},
	})
	if rec.Code != http.StatusOK && rec.Code != http.StatusCreated {
		t.Fatalf("import: %d %s", rec.Code, rec.Body.String())
	}
	indentID := body["indentId"].(string)
	rowID := e.openQuarantineRow(t, indentID)

	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/quarantine/"+rowID+"/resolve",
		map[string]any{
			"newItem": map[string]any{
				"productCode": "DF-1", "nameEn": "Dragon Fruit", "baseUom": "piece",
			},
			"purchaseUom": "piece", "packKg": 1,
		}, ""); rec.Code != http.StatusOK {
		t.Fatalf("resolve: %d %s", rec.Code, rec.Body.String())
	}

	if got := e.itemBaseUOM(t, e.itemIDByCode(t, "DF-1")); got != "piece" {
		t.Fatalf("item created in %q, want piece — quarantine ignored the chosen unit", got)
	}
}

// TestQuarantineStillDefaultsToKg: the unit is optional, and omitting it must
// keep the previous behaviour rather than store an empty unit.
func TestQuarantineStillDefaultsToKg(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)

	rec, body := e.importIndent(t, blinkit, "2027-03-02", "", false, [][]any{
		indentHeader,
		{"JBP-01", "OKRA-1", "Okra", 5, "", ""},
	})
	if rec.Code != http.StatusOK && rec.Code != http.StatusCreated {
		t.Fatalf("import: %d", rec.Code)
	}
	rowID := e.openQuarantineRow(t, body["indentId"].(string))

	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/quarantine/"+rowID+"/resolve",
		map[string]any{
			"newItem": map[string]any{"productCode": "OK-1", "nameEn": "Okra"},
		}, ""); rec.Code != http.StatusOK {
		t.Fatalf("resolve: %d", rec.Code)
	}
	if got := e.itemBaseUOM(t, e.itemIDByCode(t, "OK-1")); got != "kg" {
		t.Errorf("base unit without a choice = %q, want kg", got)
	}
}

// TestBaseUnitCorrectableWhileUnused — the repair path for the kilogram items
// already created before the choice existed.
func TestBaseUnitCorrectableWhileUnused(t *testing.T) {
	e := newEnv(t)
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "FRESH-1", "nameEn": "Fresh Item",
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create item: %d %s", rec.Code, rec.Body.String())
	}
	itemID := body["id"].(string)

	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch, "/items/"+itemID,
		map[string]any{"baseUom": "piece"}, ""); rec.Code != http.StatusOK {
		t.Fatalf("correcting an untouched item: %d %s", rec.Code, rec.Body.String())
	}
	if got := e.itemBaseUOM(t, itemID); got != "piece" {
		t.Errorf("base unit = %q, want piece", got)
	}

	// Blank is not a unit — COALESCE would otherwise store one.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch, "/items/"+itemID,
		map[string]any{"baseUom": "   "}, ""); rec.Code != http.StatusBadRequest {
		t.Errorf("empty base unit accepted: %d", rec.Code)
	}
	if got := e.itemBaseUOM(t, itemID); got != "piece" {
		t.Errorf("the refused blank overwrote the unit: %q", got)
	}
}

// TestBaseUnitLockedOnceOrdered is THE guard. One imported order line is enough:
// po_lines.base_qty is stated in the item's base unit, so changing it would
// re-denominate a real number without touching it.
func TestBaseUnitLockedOnceOrdered(t *testing.T) {
	e := newEnv(t)
	appleID, _, blinkit := e.seedCatalog(t)

	if rec, _ := e.importIndent(t, blinkit, "2027-03-03", "", false, [][]any{
		indentHeader,
		{"JBP-01", "BLK-APL", "Apple", 10, "kg", 62},
	}); rec.Code != http.StatusOK && rec.Code != http.StatusCreated {
		t.Fatalf("import failed")
	}

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPatch, "/items/"+appleID,
		map[string]any{"baseUom": "piece"}, "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("a used item accepted a base-unit change: %d %s", rec.Code, rec.Body.String())
	}
	msg, _ := body["error"].(string)
	// The refusal has to name what is in the way and what to do instead;
	// "cannot change" sends nobody anywhere.
	if !strings.Contains(msg, "channel orders") {
		t.Errorf("refusal does not name what is in the way: %q", msg)
	}
	if !strings.Contains(msg, "merge") {
		t.Errorf("refusal does not say what to do instead: %q", msg)
	}
	if got := e.itemBaseUOM(t, appleID); got != "kg" {
		t.Errorf("the refused change was written anyway: %q", got)
	}
}

// TestSupersededOrdersDoNotLockTheUnit. Re-importing a corrected file voids the
// previous PO and marks its indent replaced; those rows stay for the audit trail
// and are excluded from every live figure. Counting them meant the FIRST
// re-import froze the unit forever — which is exactly when somebody notices the
// unit was wrong, so the correction path was unusable in practice.
func TestSupersededOrdersDoNotLockTheUnit(t *testing.T) {
	e := newEnv(t)
	appleID, _, blinkit := e.seedCatalog(t)
	day := "2027-05-01"
	rows := [][]any{indentHeader, {"JBP-01", "BLK-APL", "Apple", 9, "kg", 61}}

	if rec, _ := e.importIndent(t, blinkit, day, "", false, rows); rec.Code != http.StatusOK && rec.Code != http.StatusCreated {
		t.Fatalf("first import failed")
	}
	// Locked while it stands.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch, "/items/"+appleID,
		map[string]any{"baseUom": "piece"}, ""); rec.Code != http.StatusConflict {
		t.Fatalf("a live order should lock the unit, got %d", rec.Code)
	}

	// Replace it: the old PO is voided, the old indent replaced.
	if rec, _ := e.importIndent(t, blinkit, day, "replace", true, rows); rec.Code != http.StatusOK && rec.Code != http.StatusCreated {
		t.Fatalf("replace import failed")
	}
	// Still locked — by the NEW lines, not the superseded ones.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch, "/items/"+appleID,
		map[string]any{"baseUom": "piece"}, ""); rec.Code != http.StatusConflict {
		t.Fatalf("the replacement's own lines should lock it, got %d", rec.Code)
	}

	// Drop the live lines. The voided ones remain in the table.
	e.deleteLiveOrderLines(t, appleID)
	if rec, body := e.call(t, rbac.RoleAdmin, http.MethodPatch, "/items/"+appleID,
		map[string]any{"baseUom": "piece"}, ""); rec.Code != http.StatusOK {
		t.Fatalf("superseded lines still locked the unit: %d %v", rec.Code, body)
	}
}

// deleteLiveOrderLines removes only the lines under an active PO, leaving any
// superseded rows in place — which is the state this test is about.
func (e *env) deleteLiveOrderLines(t *testing.T, itemID string) {
	t.Helper()
	pool := pgtest.Pool(t)
	ctx := tenancy.WithScope(context.Background(), tenancy.Scope{TenantID: e.tenantID})
	tx, err := tenancy.Begin(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `
		DELETE FROM po_lines l USING pos p, indents n
		WHERE l.tenant_id = current_tenant() AND l.item_id = $1
		  AND p.tenant_id = l.tenant_id AND p.id = l.po_id
		  AND n.tenant_id = p.tenant_id AND n.id = p.indent_id
		  AND p.status = 'active' AND n.status = 'active'`, uuid.MustParse(itemID)); err != nil {
		t.Fatal(err)
	}
	// The plan is derived from those lines, and the real DELETE endpoint
	// rebuilds it — dropping the item out. Doing it here too, because this
	// helper goes straight to the table and would otherwise leave a plan row
	// standing for demand that no longer exists.
	if _, err := tx.Exec(ctx, `
		DELETE FROM purchase_plan_lines
		WHERE tenant_id = current_tenant() AND item_id = $1`, uuid.MustParse(itemID)); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
}

// TestBaseUnitLockedOnceGoodsArrive — real stock arrives through a receipt, so
// the receipt is what the refusal names. Asserting on the earliest cause rather
// than the one I happened to have in mind: the guard is a chain, and the useful
// message is the first link that is actually holding.
func TestBaseUnitLockedOnceGoodsArrive(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)
	vendorID := e.seedVendor(t)
	e.gradedStock(t, appleID, vendorID, "2027-03-04", "25")

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPatch, "/items/"+appleID,
		map[string]any{"baseUom": "piece"}, "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("an item with stock accepted a base-unit change: %d %s", rec.Code, rec.Body.String())
	}
	if msg, _ := body["error"].(string); !strings.Contains(msg, "goods received") {
		t.Errorf("refusal does not name the receipt holding it: %q", msg)
	}
}

// TestBaseUnitLockedByTheLedgerAlone covers the branch nothing else reaches.
//
// Stock accounts are keyed "<itemId>/<grade>" instead of carrying an item_id
// column, so a guard written from the column list would skip them entirely.
// Every ordinary route into stock also writes a row in one of the quantity
// tables, which means the earlier links catch it first — so the ledger entry is
// seeded directly here. Without this the branch would be dead code that reads
// as covered.
func TestBaseUnitLockedByTheLedgerAlone(t *testing.T) {
	e := newEnv(t)
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "LEDGER-1", "nameEn": "Ledger Only",
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create item: %d", rec.Code)
	}
	itemID := body["id"].(string)

	// Untouched by every quantity table, so only the ledger check can refuse.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch, "/items/"+itemID,
		map[string]any{"baseUom": "piece"}, ""); rec.Code != http.StatusOK {
		t.Fatalf("guard fired before any history existed: %d", rec.Code)
	}

	e.seedStockLedgerEntry(t, itemID)

	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPatch, "/items/"+itemID,
		map[string]any{"baseUom": "kg"}, "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("a ledger entry did not lock the base unit: %d %s", rec.Code, rec.Body.String())
	}
	if msg, _ := body["error"].(string); !strings.Contains(msg, "stock movements") {
		t.Errorf("refusal does not name the ledger: %q", msg)
	}
}

// seedStockLedgerEntry writes one stock posting straight to the ledger, for the
// one guard branch no API route can reach on its own.
func (e *env) seedStockLedgerEntry(t *testing.T, itemID string) {
	t.Helper()
	pool := pgtest.Pool(t)
	ctx := tenancy.WithScope(context.Background(), tenancy.Scope{TenantID: e.tenantID})
	tx, err := tenancy.Begin(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	entryID := uuid.New()
	if _, err := tx.Exec(ctx, `
		INSERT INTO ledger_entries (tenant_id, id, kind, key, delta, created_by, ts, ref_type, ref_id)
		VALUES (current_tenant(), $1, 'stock_item', $2, 5, NULL, now(), 'test_seed', $3)`,
		entryID, itemID+"/A", entryID); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
}

// TestSettingTheSameBaseUnitIsNotAChange — an edit form posts every field, so
// resubmitting the unchanged unit must not trip the guard. Otherwise every
// unrelated save on a used item would start failing.
func TestSettingTheSameBaseUnitIsNotAChange(t *testing.T) {
	e := newEnv(t)
	appleID, _, blinkit := e.seedCatalog(t)
	if rec, _ := e.importIndent(t, blinkit, "2027-03-05", "", false, [][]any{
		indentHeader,
		{"JBP-01", "BLK-APL", "Apple", 4, "kg", 62},
	}); rec.Code != http.StatusOK && rec.Code != http.StatusCreated {
		t.Fatalf("import failed")
	}

	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch, "/items/"+appleID,
		map[string]any{"baseUom": "kg", "nameEn": "Apple Renamed"}, ""); rec.Code != http.StatusOK {
		t.Fatalf("resubmitting the unchanged base unit was refused: %d", rec.Code)
	}
}

// TestOnlyItemWritersChangeTheBaseUnit — a Packer must not re-denominate the
// catalogue.
func TestOnlyItemWritersChangeTheBaseUnit(t *testing.T) {
	e := newEnv(t)
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "GUARD-1", "nameEn": "Guarded",
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create item: %d", rec.Code)
	}
	itemID := body["id"].(string)

	for _, role := range []string{rbac.RolePacker, rbac.RoleDriver, rbac.RoleGatekeeper} {
		if rec, _ := e.call(t, role, http.MethodPatch, "/items/"+itemID,
			map[string]any{"baseUom": "piece"}, ""); rec.Code != http.StatusForbidden {
			t.Errorf("%s changed a base unit, got %d", role, rec.Code)
		}
	}
	if got := e.itemBaseUOM(t, itemID); got != "kg" {
		t.Errorf("a refused role still changed the unit: %q", got)
	}
}

// TestNumericPackQtyIsExplained. packQty travels as a string like every other
// decimal in this API, and sending a JSON number fails the decode. The handler
// used to answer "purchaseUom is required" for that — naming a field that was
// present and correct, so the obvious next move (send purchaseUom again) never
// helped. It cost two wrong attempts before anyone read the struct.
func TestNumericPackQtyIsExplained(t *testing.T) {
	e := newEnv(t)
	appleID, _, blinkit := e.seedCatalog(t)
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/items/"+appleID+"/channel-links", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("links: %d", rec.Code)
	}
	linkID := body["links"].([]any)[0].(map[string]any)["id"].(string)
	_ = blinkit

	// packQty as a NUMBER, which is what anybody writes first.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPatch,
		"/items/"+appleID+"/channel-links/"+linkID,
		map[string]any{"purchaseUom": "piece", "packQty": 3}, "")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("numeric packQty: got %d, want 400", rec.Code)
	}
	msg, _ := body["error"].(string)
	if strings.Contains(msg, "purchaseUom is required") {
		t.Errorf("still blames purchaseUom, which was supplied: %q", msg)
	}
	if !strings.Contains(msg, "packQty") {
		t.Errorf("refusal does not name the field at fault: %q", msg)
	}
}

// A pack of countable things is a whole number of them.
//
// This is the field that did the most damage on the client's data. 155 g typed
// against a piece-counted avocado multiplied every order by 0.155 — 57 avocados
// became 8.835, and packing then reported fractions of a fruit. Nothing
// objected, because 0.155 is a perfectly ordinary number.
func TestPackSizeOfACountMustBeWhole(t *testing.T) {
	e := newEnv(t)
	appleID, _, blinkit := e.seedCatalog(t)
	_ = blinkit
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch, "/items/"+appleID,
		map[string]any{"baseUom": "piece"}, ""); rec.Code != http.StatusOK {
		t.Fatalf("set the item to piece: %d", rec.Code)
	}
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/items/"+appleID+"/channel-links", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("links: %d", rec.Code)
	}
	linkID := body["links"].([]any)[0].(map[string]any)["id"].(string)
	path := "/items/" + appleID + "/channel-links/" + linkID

	// The avocado mistake, exactly.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPatch, path,
		map[string]any{"purchaseUom": "piece", "packQty": "0.155"}, "")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("a fractional pack of pieces was accepted: %d", rec.Code)
	}
	msg, _ := body["error"].(string)
	if !strings.Contains(msg, "whole") {
		t.Errorf("refusal does not explain the rule: %q", msg)
	}
	// And it points the weight at the field that is actually for weights.
	if !strings.Contains(msg, "weight") {
		t.Errorf("refusal does not say where a weight belongs: %q", msg)
	}

	// Whole counts are fine.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch, path,
		map[string]any{"purchaseUom": "piece", "packQty": "3"}, ""); rec.Code != http.StatusOK {
		t.Errorf("a whole pack of 3 was refused: %d", rec.Code)
	}
	// Zero is not a pack.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch, path,
		map[string]any{"purchaseUom": "piece", "packQty": "0"}, ""); rec.Code != http.StatusBadRequest {
		t.Errorf("a pack of zero was accepted: %d", rec.Code)
	}
}

// TestPackSizeByWeightMayBeFractional — the rule applies to counts only. Half a
// kilogram is an ordinary pack, and blocking it would stop real work.
func TestPackSizeByWeightMayBeFractional(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t) // seeded in kg
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/items/"+appleID+"/channel-links", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("links: %d", rec.Code)
	}
	linkID := body["links"].([]any)[0].(map[string]any)["id"].(string)

	for _, q := range []string{"0.5", "0.125", "48"} {
		if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch,
			"/items/"+appleID+"/channel-links/"+linkID,
			map[string]any{"purchaseUom": "kg", "packQty": q}, ""); rec.Code != http.StatusOK {
			t.Errorf("a %s kg pack was refused: %d", q, rec.Code)
		}
	}
}
