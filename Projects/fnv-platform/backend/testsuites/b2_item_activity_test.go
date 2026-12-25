package testsuites

import (
	"context"
	"net/http"
	"testing"

	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/platform/pgtest"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

// createVendorItem creates a vendor and an item via the API and returns their
// ids, for tests that then seed stock-ins / ledger entries directly.
func (e *env) createVendorItem(t *testing.T, code string) (vendorID, itemID string) {
	t.Helper()
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors", map[string]any{
		"name": "Vendor " + code, "type": "mandi",
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("vendor create: %d %s", rec.Code, rec.Body.String())
	}
	vendorID = body["id"].(string)
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": code, "nameEn": code + " item",
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("item create: %d %s", rec.Code, rec.Body.String())
	}
	itemID = body["id"].(string)
	return vendorID, itemID
}

// TestItemRateBandSuggestion covers TC-ITM-14 / FR-ITM-16: the rate-band
// suggestion is the min/max/count of the item's stock-in rates over the
// trailing 30 days, excluding older purchases and other items.
func TestItemRateBandSuggestion(t *testing.T) {
	e := newEnv(t)
	vendorID, itemID := e.createVendorItem(t, "RBAND")
	_, otherItemID := e.createVendorItem(t, "RBOTH")

	pool := pgtest.Pool(t)
	ctx := context.Background()
	tx, err := tenancy.BeginPlatform(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	insertStockIn := func(item, rate, daysAgo string) {
		if _, err := tx.Exec(ctx, `
			INSERT INTO stock_ins (tenant_id, id, fulfilment_date, vendor_id, item_id, qty, rate, status)
			VALUES ($1, $2, CURRENT_DATE - ($3 || ' days')::interval, $4, $5, 10, $6, 'confirmed')`,
			e.tenantID, uuid.New(), daysAgo, vendorID, item, rate); err != nil {
			t.Fatal(err)
		}
	}
	// In-window purchases for the item: rates 60, 90, 75 → min 60, max 90.
	insertStockIn(itemID, "60", "2")
	insertStockIn(itemID, "90", "10")
	insertStockIn(itemID, "75", "29")
	// Excluded: this item but >30 days old.
	insertStockIn(itemID, "999", "45")
	// Excluded: another item, in window.
	insertStockIn(otherItemID, "5", "1")
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/items/"+itemID+"/rate-band-suggestion", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("suggestion: %d %s", rec.Code, rec.Body.String())
	}
	if body["min"] != "60" || body["max"] != "90" {
		t.Fatalf("min/max = %v/%v, want 60/90 (older 999 and other item excluded)", body["min"], body["max"])
	}
	if c, _ := body["count"].(float64); c != 3 {
		t.Fatalf("count = %v, want 3", body["count"])
	}

	// An item with no purchase history: null band, zero count.
	_, emptyItemID := e.createVendorItem(t, "RBEMPTY")
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/items/"+emptyItemID+"/rate-band-suggestion", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("empty suggestion: %d %s", rec.Code, rec.Body.String())
	}
	if body["min"] != nil || body["max"] != nil {
		t.Fatalf("empty min/max = %v/%v, want null/null", body["min"], body["max"])
	}
	if c, _ := body["count"].(float64); c != 0 {
		t.Fatalf("empty count = %v, want 0", body["count"])
	}
}

// TestItemActivity covers TC-ITM-09 / FR-ITM-11: the activity rollup sums the
// item's ledger movements over the window (purchased/packed/dispatched by
// ref_type), sums wastage from wastage_records, and reports current on-hand
// from ledger_accounts.cached_balance (not windowed). Movements outside the
// window are excluded from the flows but not from current stock.
func TestItemActivity(t *testing.T) {
	e := newEnv(t)
	_, itemID := e.createVendorItem(t, "ACT")

	pool := pgtest.Pool(t)
	ctx := context.Background()
	tx, err := tenancy.BeginPlatform(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	entry := func(bucket, delta, refType, tsExpr string) {
		if _, err := tx.Exec(ctx, `
			INSERT INTO ledger_entries (tenant_id, id, kind, key, delta, ref_type, ref_id, ts)
			VALUES ($1, $2, 'stock_item', $3, $4, $5, $6, `+tsExpr+`)`,
			e.tenantID, uuid.New(), itemID+"/"+bucket, delta, refType, uuid.NewString()); err != nil {
			t.Fatal(err)
		}
	}
	account := func(bucket, bal string) {
		if _, err := tx.Exec(ctx, `
			INSERT INTO ledger_accounts (tenant_id, kind, key, cached_balance)
			VALUES ($1, 'stock_item', $2, $3)`,
			e.tenantID, itemID+"/"+bucket, bal); err != nil {
			t.Fatal(err)
		}
	}
	wastage := func(qty, tsExpr string) {
		if _, err := tx.Exec(ctx, `
			INSERT INTO wastage_records (tenant_id, id, source, ref_id, item_id, qty, ts)
			VALUES ($1, $2, 'packing', $3, $4, $5, `+tsExpr+`)`,
			e.tenantID, uuid.New(), uuid.New(), itemID, qty); err != nil {
			t.Fatal(err)
		}
	}

	inWindow := "now() - interval '3 days'"
	outWindow := "now() - interval '40 days'"

	// In-window movements: purchased 100 (stock_in→/U), packed 70
	// (packing_output→/P), dispatched 50 (dispatch leaves /P as -50).
	entry("U", "100", "stock_in", inWindow)
	entry("P", "70", "packing_output", inWindow)
	entry("P", "-50", "dispatch", inWindow)
	// Out-of-window: must NOT count toward the windowed flows.
	entry("U", "999", "stock_in", outWindow)
	entry("P", "-999", "dispatch", outWindow)
	// Wastage: 8 in window, 5 outside → windowed sum 8.
	wastage("8", inWindow)
	wastage("5", outWindow)
	// Current on-hand across buckets: U 30 + A 10 + P 20 = 60 (not windowed).
	account("U", "30")
	account("A", "10")
	account("P", "20")
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/items/"+itemID+"/activity?days=30", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("activity: %d %s", rec.Code, rec.Body.String())
	}
	if body["purchased"] != "100" {
		t.Fatalf("purchased = %v, want 100", body["purchased"])
	}
	if body["packed"] != "70" {
		t.Fatalf("packed = %v, want 70", body["packed"])
	}
	if body["dispatched"] != "50" {
		t.Fatalf("dispatched = %v, want 50 (Σ|delta| of dispatch in window)", body["dispatched"])
	}
	if body["wastage"] != "8" {
		t.Fatalf("wastage = %v, want 8", body["wastage"])
	}
	if body["currentStock"] != "60" {
		t.Fatalf("currentStock = %v, want 60 (sum of cached_balance, not windowed)", body["currentStock"])
	}
	if d, _ := body["days"].(float64); d != 30 {
		t.Fatalf("days = %v, want 30", body["days"])
	}

	// A 7-day window still excludes the 3-days-ago in-window rows? No — 3 days
	// is inside 7, so flows are unchanged, but this confirms the days param is
	// honoured and clamped. days=9 also keeps the 3-day rows.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/items/"+itemID+"/activity?days=7", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("activity 7d: %d %s", rec.Code, rec.Body.String())
	}
	if body["purchased"] != "100" || body["dispatched"] != "50" {
		t.Fatalf("7d flows = %v/%v, want 100/50", body["purchased"], body["dispatched"])
	}
	if d, _ := body["days"].(float64); d != 7 {
		t.Fatalf("7d days = %v, want 7", body["days"])
	}

	// days out of range clamps to 365 (no error).
	rec, _ = e.call(t, rbac.RoleAdmin, http.MethodGet, "/items/"+itemID+"/activity?days=9999", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("activity clamp: %d", rec.Code)
	}
}
