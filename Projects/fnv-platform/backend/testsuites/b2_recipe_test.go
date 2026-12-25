package testsuites

// Cut & Process recipes end to end: a basket ordered by a channel is exploded
// into its components on the buying list (and the basket itself never appears),
// and packing the basket draws its components down from stock.

import (
	"net/http"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

func TestRecipeExplodesToComponentsAndPacksFromThem(t *testing.T) {
	e := newEnv(t)
	appleID, beansID, blinkit := e.seedCatalog(t)
	day := "2027-05-01"

	// A Blinkit store to order through.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/channels/"+blinkit+"/stores",
		map[string]any{"storeCode": "JBP-B1", "name": "Basket Store"}, ""); rec.Code != http.StatusCreated && rec.Code != http.StatusOK {
		t.Fatalf("store: %d", rec.Code)
	}

	// Pooja Basket = apple 0.25 kg + beans 0.1 kg per basket, sold on Blinkit.
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/recipes", map[string]any{
		"productCode": "PBSKT", "nameEn": "Pooja Basket", "baseUom": "piece",
		"components": []map[string]any{
			{"componentItemId": appleID, "qty": "0.25", "uom": "kg"},
			{"componentItemId": beansID, "qty": "0.1", "uom": "kg"},
		},
		"channelLinks": []map[string]any{{"channelId": blinkit, "channelCode": "BLK-PB"}},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create recipe: %d %s", rec.Code, rec.Body.String())
	}
	basketID := body["id"].(string)

	// Blinkit orders 10 baskets.
	rows := [][]any{indentHeader, {"JBP-B1", "BLK-PB", "Pooja Basket", 10, "piece", 100}}
	if rec, _ := e.importIndent(t, blinkit, day, "", false, rows); rec.Code != http.StatusCreated {
		t.Fatalf("import basket indent: %d %s", rec.Code, rec.Body.String())
	}

	// The buying list explodes the basket into components and hides the basket.
	rec, genBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/purchase-plans/generate?date="+day, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("plan generate: %d %s", rec.Code, rec.Body.String())
	}
	// Two component lines (apple, beans), and no basket line.
	if g, _ := genBody["generated"].(float64); g != 2 {
		t.Errorf("plan generated %v lines, want 2 (apple + beans, basket excluded)", genBody["generated"])
	}
	e.releaseDay(t, day)
	_, body = e.call(t, rbac.RoleSupervisor, http.MethodGet, "/purchases/progress?date="+day, nil, "")
	var haveApple, haveBeans, haveBasket bool
	for _, p := range body["progress"].([]any) {
		switch p.(map[string]any)["itemId"] {
		case appleID:
			haveApple = true
		case beansID:
			haveBeans = true
		case basketID:
			haveBasket = true
		}
	}
	if haveBasket {
		t.Error("the basket must not appear on the buying list — it is assembled, not bought")
	}
	if !haveApple || !haveBeans {
		t.Errorf("the basket's components must be on the buying list: apple=%v beans=%v", haveApple, haveBeans)
	}

	// Grade component stock, then generate and pack the basket.
	_, vBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Basket Mandi", "type": "mandi", "phone": "9555591234"}, "")
	vendor := vBody["id"].(string)
	e.gradedStock(t, appleID, vendor, day, "5")
	e.gradedStock(t, beansID, vendor, day, "5")

	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/packing/generate?date="+day, map[string]any{}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("packing generate: %d %s", rec.Code, rec.Body.String())
	}
	_, wb := e.call(t, rbac.RoleAdmin, http.MethodGet, "/work-orders?date="+day, nil, "")
	var lineID string
	for _, w := range wb["workOrders"].([]any) {
		for _, l := range w.(map[string]any)["lines"].([]any) {
			lm := l.(map[string]any)
			if lm["itemId"] == basketID {
				lineID = lm["id"].(string)
			}
		}
	}
	if lineID == "" {
		t.Fatal("no basket packing line was generated")
	}

	// Pack all 10 baskets.
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/work-order-lines/"+lineID+"/packing",
		map[string]any{"inputQty": "10", "goodQty": "10"}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("pack basket: %d %s", rec.Code, rec.Body.String())
	}

	// Components drew down (apple 5 − 10×0.25 = 2.5, beans 5 − 10×0.1 = 4); the
	// basket itself is now 10 packed.
	if got := e.gradeBalance(t, appleID, "A"); got != "2.5" {
		t.Errorf("apple grade-A after packing baskets = %s, want 2.5", got)
	}
	if got := e.gradeBalance(t, beansID, "A"); got != "4" {
		t.Errorf("beans grade-A after packing baskets = %s, want 4", got)
	}
	if got := e.gradeBalance(t, basketID, "P"); got != "10" {
		t.Errorf("baskets packed = %s, want 10", got)
	}
}

// TestRecipeCodeAddedByEditMergesDemand covers the reported flow: a Cut & Process
// basket is created first WITHOUT a marketplace code, then the cut-veg SKU is
// attached to it via edit. An indent that carries both a direct order for a
// component AND the basket must then buy the component ONCE, summed — the basket
// never becoming a plain item on the list.
func TestRecipeCodeAddedByEditMergesDemand(t *testing.T) {
	e := newEnv(t)
	appleID, _, blinkit := e.seedCatalog(t)
	day := "2027-06-01"

	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/channels/"+blinkit+"/stores",
		map[string]any{"storeCode": "JBP-B1", "name": "Basket Store"}, ""); rec.Code != http.StatusCreated && rec.Code != http.StatusOK {
		t.Fatalf("store: %d", rec.Code)
	}

	// A cut-veg basket = 1 kg apple each, created with NO channel code yet.
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/recipes", map[string]any{
		"productCode": "CUTVEG", "nameEn": "Cut Veg Basket", "baseUom": "piece",
		"components": []map[string]any{{"componentItemId": appleID, "qty": "1", "uom": "kg"}},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create recipe: %d %s", rec.Code, rec.Body.String())
	}
	basketID := body["id"].(string)

	// Attach the marketplace SKU code to the existing basket via edit.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPut, "/recipes/"+basketID, map[string]any{
		"nameEn":       "Cut Veg Basket",
		"components":   []map[string]any{{"componentItemId": appleID, "qty": "1", "uom": "kg"}},
		"channelLinks": []map[string]any{{"channelId": blinkit, "channelCode": "BLK-CUTVEG"}},
	}, ""); rec.Code != http.StatusOK {
		t.Fatalf("attach code via edit: %d %s", rec.Code, rec.Body.String())
	}

	// Indent: 12 kg apple ordered directly + 6 cut-veg baskets (= 6 kg apple).
	rows := [][]any{
		indentHeader,
		{"JBP-B1", "BLK-APL", "Apple", 12, "kg", 60},
		{"JBP-B1", "BLK-CUTVEG", "Cut Veg Basket", 6, "piece", 100},
	}
	if rec, _ := e.importIndent(t, blinkit, day, "", false, rows); rec.Code != http.StatusCreated {
		t.Fatalf("import indent: %d %s", rec.Code, rec.Body.String())
	}

	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/purchase-plans/generate?date="+day, nil, ""); rec.Code != http.StatusOK {
		t.Fatalf("plan generate: %d %s", rec.Code, rec.Body.String())
	}
	e.releaseDay(t, day)
	_, prog := e.call(t, rbac.RoleSupervisor, http.MethodGet, "/purchases/progress?date="+day, nil, "")
	var appleOrdered string
	var haveBasket bool
	for _, p := range prog["progress"].([]any) {
		m := p.(map[string]any)
		switch m["itemId"] {
		case appleID:
			// "ordered" is the raw day demand, before buffer/wastage/stock.
			appleOrdered, _ = m["ordered"].(string)
		case basketID:
			haveBasket = true
		}
	}
	if haveBasket {
		t.Error("the basket must not appear on the buying list — it is assembled from components, not bought")
	}
	// 12 direct + 6 exploded from the baskets = one apple line of 18.
	if appleOrdered != "18" {
		t.Errorf("apple demand = %q, want 18 (12 direct + 6 from baskets, merged into one line)", appleOrdered)
	}
}

// TestQuarantineRanksBasketFirstForCutName: an unmatched row whose name is
// cut/processed ranks the Cut & Process basket above an otherwise-exact plain
// item, so the operator maps the code to the basket instead of onboarding a
// duplicate. Isolates the ranking: the plain item is the EXACT name match, and
// the basket only wins because the name is cut-like.
func TestQuarantineRanksBasketFirstForCutName(t *testing.T) {
	e := newEnv(t)
	appleID, _, blinkit := e.seedCatalog(t)
	day := "2027-07-01"

	// A plain item that is the exact name match for the imported row.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "BGC", "nameEn": "Bitter Gourd Cut",
	}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("plain item: %d", rec.Code)
	}
	// A basket with an extra word — a worse word-overlap match than the plain
	// item, so without the cut-name boost it would rank BELOW it.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/recipes", map[string]any{
		"productCode": "BGCF", "nameEn": "Bitter Gourd Cut Fresh", "baseUom": "piece",
		"components": []map[string]any{{"componentItemId": appleID, "qty": "1", "uom": "kg"}},
	}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("basket: %d", rec.Code)
	}

	// Import an unmatched code whose NAME is the cut-like "Bitter Gourd Cut".
	rec, body := e.importIndent(t, blinkit, day, "", false, [][]any{
		indentHeader,
		{"JBP-B1", "BLK-UNSEEN", "Bitter Gourd Cut", 5, "piece", 50},
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("import: %d %s", rec.Code, rec.Body.String())
	}
	indentID := body["indentId"].(string)

	_, q := e.call(t, rbac.RoleAdmin, http.MethodGet, "/indents/"+indentID+"/quarantine", nil, "")
	rows := q["rows"].([]any)
	if len(rows) == 0 {
		t.Fatal("expected a quarantine row for the unmatched code")
	}
	sugg := rows[0].(map[string]any)["suggestions"].([]any)
	if len(sugg) == 0 {
		t.Fatal("expected suggestions for the cut-like row")
	}
	top := sugg[0].(map[string]any)
	if top["isRecipe"] != true {
		t.Errorf("top suggestion isRecipe=%v (%v), want the basket first for a cut-like name",
			top["isRecipe"], top["nameEn"])
	}
	if top["nameEn"] != "Bitter Gourd Cut Fresh" {
		t.Errorf("top suggestion = %q, want the basket 'Bitter Gourd Cut Fresh'", top["nameEn"])
	}
}

// TestRecipeEditRemovesCode: editing a basket to drop a marketplace code runs
// the shared unmap path (reconcileRecipeLinks → unmapCodeEffects) without error
// and the code is gone afterwards. The recipe itself stays — removing a code is
// an unmap, not a delete.
func TestRecipeEditRemovesCode(t *testing.T) {
	e := newEnv(t)
	appleID, _, blinkit := e.seedCatalog(t)

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/recipes", map[string]any{
		"productCode": "RMV", "nameEn": "Removable Basket", "baseUom": "piece",
		"components":   []map[string]any{{"componentItemId": appleID, "qty": "1", "uom": "kg"}},
		"channelLinks": []map[string]any{{"channelId": blinkit, "channelCode": "BLK-RMV"}},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create recipe: %d %s", rec.Code, rec.Body.String())
	}
	basketID := body["id"].(string)

	// Edit removing every code.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPut, "/recipes/"+basketID, map[string]any{
		"nameEn":       "Removable Basket",
		"components":   []map[string]any{{"componentItemId": appleID, "qty": "1", "uom": "kg"}},
		"channelLinks": []map[string]any{},
	}, ""); rec.Code != http.StatusOK {
		t.Fatalf("edit remove code: %d %s", rec.Code, rec.Body.String())
	}

	_, rl := e.call(t, rbac.RoleSupervisor, http.MethodGet, "/recipes", nil, "")
	var found bool
	for _, r := range rl["recipes"].([]any) {
		m := r.(map[string]any)
		if m["itemId"] == basketID {
			found = true
			if ch, _ := m["channels"].([]any); len(ch) != 0 {
				t.Errorf("basket still has %d code(s) after removing them", len(ch))
			}
		}
	}
	if !found {
		t.Error("the recipe should still exist after removing its code (unmap, not delete)")
	}
}

// TestRecipeBasketPricesFromComponents: a basket has no purchase rate of its
// own, so on the Pricing screen its base price is the summed cost of its
// components — each component's latest rate × how much of it one basket holds.
func TestRecipeBasketPricesFromComponents(t *testing.T) {
	e := newEnv(t)
	appleID, _, blinkit := e.seedCatalog(t)
	day := "2027-05-10"

	// Apple bought at ₹40/kg so its latest rate is on record.
	_, vBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Price Mandi", "type": "mandi", "phone": "9555592000"}, "")
	e.buyFrom(t, day, vBody["id"].(string), appleID, "10", "kg", "40")

	// A basket holding 0.25 kg of apple, sold on Blinkit so it shows on Pricing.
	rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/recipes", map[string]any{
		"productCode": "PBSKT2", "nameEn": "Apple Basket", "baseUom": "piece",
		"components":   []map[string]any{{"componentItemId": appleID, "qty": "0.25", "uom": "kg"}},
		"channelLinks": []map[string]any{{"channelId": blinkit, "channelCode": "BLK-AB"}},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create recipe: %d %s", rec.Code, rec.Body.String())
	}

	prec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/pricing", nil, "")
	if prec.Code != http.StatusOK {
		t.Fatalf("pricing GET: %d %s", prec.Code, prec.Body.String())
	}
	var found map[string]any
	for _, r := range body["rows"].([]any) {
		if m := r.(map[string]any); m["nameEn"] == "Apple Basket" {
			found = m
		}
	}
	if found == nil {
		t.Fatal("the basket does not appear on the pricing screen")
	}
	if found["isRecipe"] != true {
		t.Errorf("basket row is not flagged isRecipe: %v", found["isRecipe"])
	}
	// 40 × 0.25 = 10 material cost per basket, derived from the component.
	if bp, _ := found["basePrice"].(string); bp != "10" && bp != "10.00" {
		t.Errorf("basket base price = %q, want 10 (apple 40 x 0.25 kg)", bp)
	}
}
