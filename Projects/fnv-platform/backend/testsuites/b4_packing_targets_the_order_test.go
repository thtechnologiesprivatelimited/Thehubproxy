package testsuites

// The packer must be told what the store ORDERED, not a target quietly reduced
// to whatever stock covers.
//
// Reported from the floor: "the packing is showing less order number than it
// was originally asked — here the demand is 6 but showing to pack 5 only."
// Measured the same day: 10 stores ordered 32 avocados, 27 were in stock, and
// every target had been rewritten downward. The packers then packed 27 of 27
// and the board read 100% complete while four shops went short. The day looked
// finished BECAUSE it was short, which is the opposite of what a plan is for.

import (
	"net/http"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

func TestCountedItemTargetsTheOrderedQuantityNotTheStock(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)
	day := "2026-12-11"

	// A counted item: base_uom piece, and a conversion whose label carries no
	// digit — exactly the avocado's {"TRAY": 20}, which is what used to send it
	// down the stock-capped path.
	_, item := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "AVO-T", "nameEn": "Avocado Target", "baseUom": "piece",
		"uomConversions": map[string]any{"TRAY": 20},
		"channelLinks": []map[string]any{
			{"channelId": blinkit, "channelCode": "BLK-AVOT", "purchaseUom": "piece", "packQty": "1"},
		},
	}, "")
	itemID, _ := item["id"].(string)
	if itemID == "" {
		t.Fatalf("item create failed: %v", item)
	}

	// One store orders 6.
	if rec, b := e.call(t, rbac.RoleAdmin, http.MethodPost, "/indents/manual", map[string]any{
		"channelId": blinkit, "fulfilmentDate": day,
		"lines": []map[string]any{{"storeCode": "JBP-77", "itemId": itemID, "qty": "6", "uom": "piece"}},
	}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("indent: %d %v", rec.Code, b)
	}

	// Only 5 are graded and on hand.
	_, vendor := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Target Mandi", "type": "mandi", "phone": "9777700088"}, "")
	e.gradedStock(t, itemID, vendor["id"].(string), day, "5")

	if rec, b := e.call(t, rbac.RoleAdmin, http.MethodPost, "/packing/generate?date="+day, nil, ""); rec.Code != http.StatusOK && rec.Code != http.StatusCreated {
		t.Fatalf("generate: %d %v", rec.Code, b)
	}

	_, wos := e.call(t, rbac.RoleAdmin, http.MethodGet, "/work-orders?date="+day, nil, "")
	var target string
	for _, raw := range wos["workOrders"].([]any) {
		wo := raw.(map[string]any)
		if wo["status"] == "cancelled" {
			continue
		}
		for _, rawLine := range wo["lines"].([]any) {
			l := rawLine.(map[string]any)
			if l["itemId"] == itemID {
				target, _ = l["targetQty"].(string)
			}
		}
	}

	// The whole point: 6, not 5. The packer packs 5 and records 1 short, so the
	// shortfall is on the board instead of being erased from the target.
	if target != "6" {
		t.Errorf("target = %q, want 6 — the store ordered 6, and 5 in stock must "+
			"show as a shortfall rather than rewrite the order", target)
	}
}

// Weighed items keep proportional sharing: a shortfall belongs across every
// store, not concentrated on whoever gets packed last.
func TestWeighedItemStillSharesShortStockAcrossStores(t *testing.T) {
	e := newEnv(t)
	appleID, _, blinkit := e.seedCatalog(t)
	day := "2026-12-12"

	if rec, _ := e.importIndent(t, blinkit, day, "", false, [][]any{
		indentHeader,
		{"JBP-A1", "BLK-APL", "Apple", 30, "kg", 40},
		{"JBP-A2", "BLK-APL", "Apple", 30, "kg", 40},
	}); rec.Code != http.StatusCreated {
		t.Fatal("indent")
	}
	_, vendor := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Weighed Mandi", "type": "mandi", "phone": "9777700099"}, "")
	e.gradedStock(t, appleID, vendor["id"].(string), day, "30") // half of what is wanted

	if rec, b := e.call(t, rbac.RoleAdmin, http.MethodPost, "/packing/generate?date="+day, nil, ""); rec.Code != http.StatusOK && rec.Code != http.StatusCreated {
		t.Fatalf("generate: %d %v", rec.Code, b)
	}
	_, wos := e.call(t, rbac.RoleAdmin, http.MethodGet, "/work-orders?date="+day, nil, "")

	served := 0
	for _, raw := range wos["workOrders"].([]any) {
		wo := raw.(map[string]any)
		if wo["status"] == "cancelled" {
			continue
		}
		for _, rawLine := range wo["lines"].([]any) {
			if rawLine.(map[string]any)["itemId"] == appleID {
				served++
			}
		}
	}
	if served != 2 {
		t.Errorf("%d of 2 stores got a line — short stock must be shared, not "+
			"given to whoever comes first", served)
	}
}
