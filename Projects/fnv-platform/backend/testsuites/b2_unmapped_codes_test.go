package testsuites

import (
	"net/http"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// Unmapped marketplace codes wait for a human (FR-IND-05, ADR 0007).
//
// The importer used to onboard a code by itself whenever the UOM happened to
// state a pack weight ("250g", "3Units(350-380g)"). It named the new item after
// the marketplace's wording and gave it the marketplace's own code as its
// product code, deduping only on that — so two channels could never collide,
// and Blinkit's "Green Chilli" and Flipkart's "Chilli Green" became two items,
// two requirement rows and two trips to the mandi for one chilli.
//
// Now every unmatched row quarantines regardless of what its UOM says, and none
// of them reach the day requirement until somebody resolves them.
func TestUnmappedCodesQuarantineRegardlessOfUom(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)

	rec, body := e.importIndent(t, blinkit, "2026-08-01", "", false, [][]any{
		indentHeader,
		{"JBP-01", "BLK-APL", "Apple", 40, "kg", 62},
		// A stated pack weight is no longer a licence to invent an item.
		{"JBP-01", "NEW-ROSE", "Button Rose", 2, "100gm", 30},
		{"JBP-01", "NEW-MIX", "Veg Mix", 3, "3Units(350-380g)", 45},
		// A bare count never was.
		{"JBP-01", "NEW-COUNT", "Mystery Bunch", 5, "2 units", 20},
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("import: %d %s", rec.Code, rec.Body.String())
	}
	summary := body["summary"].(map[string]any)
	if got := summary["quarantined"].(float64); got != 3 {
		t.Fatalf("quarantined = %v, want 3 (rose + mix + count)", got)
	}
	if got := summary["matched"].(float64); got != 1 {
		t.Fatalf("matched = %v, want 1 (only the pre-mapped apple)", got)
	}

	// None of the three may appear on the order. This is the assertion that
	// would have caught the duplicate factory: an auto-created item shows up
	// here looking perfectly ordinary.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/requirements?date=2026-08-01", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("requirements: %d", rec.Code)
	}
	if got := body["openQuarantine"].(float64); got != 3 {
		t.Errorf("openQuarantine = %v, want 3", got)
	}
	for _, r := range body["items"].([]any) {
		switch name := r.(map[string]any)["nameEn"].(string); name {
		case "Button Rose", "Veg Mix", "Mystery Bunch":
			t.Errorf("%q reached the day requirement without being mapped", name)
		}
	}
}

// The quarantine screen must offer the item the row probably means, or mapping
// stays harder than creating a duplicate and the operator takes the easy path.
//
// Word set, not string distance: every duplicate pair this system has actually
// produced differs only in word order.
func TestQuarantineSuggestsTheLikelyExistingItem(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)

	// "Apple" is in the seeded catalogue. A second channel calling the same
	// fruit "Apple Royal Gala" must be pointed back at it.
	rec, body := e.importIndent(t, blinkit, "2026-08-05", "", false, [][]any{
		indentHeader,
		{"JBP-01", "BLK-GALA", "Apple Royal Gala", 4, "2 units", 90},
		{"JBP-01", "BLK-XYZ", "Zzzz Unrelated Thing", 1, "1 unit", 10},
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("import: %d %s", rec.Code, rec.Body.String())
	}
	indentID := body["indentId"].(string)

	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/indents/"+indentID+"/quarantine", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("quarantine list: %d", rec.Code)
	}
	byName := map[string][]any{}
	for _, r := range body["rows"].([]any) {
		row := r.(map[string]any)
		sg, _ := row["suggestions"].([]any)
		byName[row["itemName"].(string)] = sg
	}

	gala := byName["Apple Royal Gala"]
	if len(gala) == 0 {
		t.Fatal(`no suggestion for "Apple Royal Gala" — "Apple" is in the catalogue`)
	}
	if got := gala[0].(map[string]any)["nameEn"].(string); got != "Apple" {
		t.Errorf("top suggestion = %q, want \"Apple\"", got)
	}

	// And it must stay quiet when there is genuinely nothing to suggest — a
	// suggestion list that is never empty is noise, not help.
	if got := byName["Zzzz Unrelated Thing"]; len(got) != 0 {
		t.Errorf("unrelated row got suggestions: %v", got)
	}
}

// Resolving a code must be a one-time cost: the mapping is remembered, so the
// next file matches it. Without this every upload would breed a duplicate.
func TestResolvedCodeMatchesOnTheNextImport(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)

	rows := [][]any{indentHeader, {"JBP-01", "NEW-ROSE", "Button Rose", 2, "100gm", 30}}
	rec, body := e.importIndent(t, blinkit, "2026-08-02", "", false, rows)
	if rec.Code != http.StatusCreated || body["summary"].(map[string]any)["quarantined"].(float64) != 1 {
		t.Fatalf("first import: %d %s", rec.Code, rec.Body.String())
	}
	indentID := body["indentId"].(string)

	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/indents/"+indentID+"/quarantine", nil, "")
	rowID := body["rows"].([]any)[0].(map[string]any)["id"].(string)
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/quarantine/"+rowID+"/resolve",
		map[string]any{"newItem": map[string]any{"productCode": "ROSE", "nameEn": "Button Rose"}}, ""); rec.Code != http.StatusOK {
		t.Fatalf("resolve: %d %s", rec.Code, rec.Body.String())
	}

	// The resolution carried the pack weight the file stated, so the quantity
	// is in kilograms and not in "100gm"s.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/requirements?date=2026-08-02", nil, "")
	found := false
	for _, r := range body["items"].([]any) {
		row := r.(map[string]any)
		if row["nameEn"].(string) != "Button Rose" {
			continue
		}
		found = true
		if row["baseUom"].(string) != "kg" || row["totalQty"].(string) != "0.2" {
			t.Errorf("Button Rose = %v %v, want 0.2 kg (2 x 100 g)", row["totalQty"], row["baseUom"])
		}
	}
	if !found {
		t.Fatal("Button Rose did not join the day requirement after resolution")
	}

	// Second file, same code: matched, nothing new quarantined, no fork.
	rec, body = e.importIndent(t, blinkit, "2026-08-03", "", false, rows)
	if rec.Code != http.StatusCreated {
		t.Fatalf("second import: %d %s", rec.Code, rec.Body.String())
	}
	if s := body["summary"].(map[string]any); s["matched"].(float64) != 1 || s["quarantined"].(float64) != 0 {
		t.Fatalf("second import should match the resolved item, got %v", s)
	}
}

// A marketplace that respells a pack it has already sent must not quarantine:
// toBase resolves the conversion by a folded key, so "100 GM" finds what was
// learned as "100gm" (ADR 0007 stage 1). Before the fold, every new spelling
// quarantined rows for an item that was already completely mapped.
func TestRespelledPackStillMatches(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)

	rec, body := e.importIndent(t, blinkit, "2026-08-06", "", false,
		[][]any{indentHeader, {"JBP-01", "NEW-ROSE", "Button Rose", 2, "100gm", 30}})
	if rec.Code != http.StatusCreated {
		t.Fatalf("first import: %d %s", rec.Code, rec.Body.String())
	}
	indentID := body["indentId"].(string)
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/indents/"+indentID+"/quarantine", nil, "")
	rowID := body["rows"].([]any)[0].(map[string]any)["id"].(string)
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/quarantine/"+rowID+"/resolve",
		map[string]any{"newItem": map[string]any{"productCode": "ROSE2", "nameEn": "Button Rose"}}, ""); rec.Code != http.StatusOK {
		t.Fatalf("resolve: %d", rec.Code)
	}

	// Same pack, different spelling and case.
	rec, body = e.importIndent(t, blinkit, "2026-08-07", "", false,
		[][]any{indentHeader, {"JBP-01", "NEW-ROSE", "Button Rose", 3, "100 GM", 30}})
	if rec.Code != http.StatusCreated {
		t.Fatalf("respelled import: %d %s", rec.Code, rec.Body.String())
	}
	if s := body["summary"].(map[string]any); s["matched"].(float64) != 1 || s["quarantined"].(float64) != 0 {
		t.Fatalf("a respelled pack quarantined: %v", s)
	}
}

// ADR 0007 stage 5: an item bought by the piece stays in pieces all the way to
// the purchase list. Before this, auto-create forced every item into kilograms
// and somebody had to invent a weight per lemon so the row could convert — so
// the buyer read "10.2 kg of lemon" off a list he fills by counting lemons.
func TestPieceItemsAreCountedNotWeighed(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)

	// A piece-denominated item, created deliberately as the operator now would.
	rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "LEMON", "nameEn": "Lemon", "baseUom": "piece",
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create item: %d %s", rec.Code, rec.Body.String())
	}

	rec, body := e.importIndent(t, blinkit, "2026-08-10", "", false,
		[][]any{indentHeader, {"JBP-01", "BLK-LEM", "Lemon", 19, "3unit", 12}})
	if rec.Code != http.StatusCreated {
		t.Fatalf("import: %d %s", rec.Code, rec.Body.String())
	}
	indentID := body["indentId"].(string)

	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/indents/"+indentID+"/quarantine", nil, "")
	rows := body["rows"].([]any)
	if len(rows) != 1 {
		t.Fatalf("want 1 quarantined row, got %d", len(rows))
	}
	row := rows[0].(map[string]any)
	// The suggestion must find the item we just made.
	sg, _ := row["suggestions"].([]any)
	if len(sg) == 0 || sg[0].(map[string]any)["nameEn"].(string) != "Lemon" {
		t.Fatalf("expected a Lemon suggestion, got %v", sg)
	}
	itemID := sg[0].(map[string]any)["itemId"].(string)

	// Mapping must succeed WITHOUT anybody supplying a weight: "3unit" states
	// the pack in the unit the item is actually bought in.
	rec, _ = e.call(t, rbac.RoleAdmin, http.MethodPost, "/quarantine/"+row["id"].(string)+"/resolve",
		map[string]any{"itemId": itemID}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("resolve without a weight: %d %s", rec.Code, rec.Body.String())
	}

	// 19 packs x 3 lemons = 57 lemons, not 2.85 kg.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/requirements?date=2026-08-10", nil, "")
	found := false
	for _, r := range body["items"].([]any) {
		row := r.(map[string]any)
		if row["nameEn"].(string) != "Lemon" {
			continue
		}
		found = true
		if row["baseUom"].(string) != "piece" || row["totalQty"].(string) != "57" {
			t.Errorf("Lemon = %v %v, want 57 piece", row["totalQty"], row["baseUom"])
		}
	}
	if !found {
		t.Fatal("Lemon did not reach the purchase list")
	}
}

// ADR 0007 stage 4: the pack size pinned on the LINK beats whatever the file
// happens to say. This is what stops one product splitting because two
// marketplaces word the same pack differently — Blinkit sends "1 unit (2 kg)"
// for the watermelon that Flipkart calls "1 unit".
func TestLinkPackDefinitionBeatsTheFilesWording(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "WMLN", "nameEn": "Watermelon", "baseUom": "kg",
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create item: %d %s", rec.Code, rec.Body.String())
	}
	itemID := body["id"].(string)

	// The link says one ordered unit is 2 kg. The file will say only "1 unit",
	// which states no weight at all and would otherwise quarantine forever.
	rec, _ = e.call(t, rbac.RoleAdmin, http.MethodPost, "/items/"+itemID+"/channel-links", map[string]any{
		"channelId": blinkit, "channelCode": "BLK-WMLN", "channelName": "Kiran Watermelon", "packQty": "2",
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create link: %d %s", rec.Code, rec.Body.String())
	}

	rec, body = e.importIndent(t, blinkit, "2026-08-11", "", false,
		[][]any{indentHeader, {"JBP-01", "BLK-WMLN", "Kiran Watermelon", 5, "1 unit", 80}})
	if rec.Code != http.StatusCreated {
		t.Fatalf("import: %d %s", rec.Code, rec.Body.String())
	}
	if s := body["summary"].(map[string]any); s["matched"].(float64) != 1 || s["quarantined"].(float64) != 0 {
		t.Fatalf("a pinned pack still quarantined: %v", s)
	}

	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/requirements?date=2026-08-11", nil, "")
	for _, r := range body["items"].([]any) {
		row := r.(map[string]any)
		if row["nameEn"].(string) == "Watermelon" && row["totalQty"].(string) != "10" {
			t.Errorf("Watermelon = %v, want 10 (5 units x 2 kg from the link)", row["totalQty"])
		}
	}
}

// A mapping decision is about a CODE, not a row.
//
// One unknown SKU arrives once per store: on the reference estate 28 codes
// produced 86 quarantine rows and one apple alone accounted for 9. Resolving a
// single row makes the operator repeat the same judgement nine times — and
// stopping after one leaves the other stores' demand out of the buy list even
// though the item is now correctly mapped, with nothing on screen to say so.
func TestResolvingACodeClearsEveryStoreAndDate(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)

	rows := [][]any{indentHeader}
	for _, store := range []string{"JBP-01", "JBP-02", "JBP-03"} {
		rows = append(rows, []any{store, "BLK-NEWAPPLE", "Washington Apple", 2, "2 pieces", 95})
	}
	dayA, dayB := "2026-10-01", "2026-10-02"
	for _, day := range []string{dayA, dayB} {
		if rec, _ := e.importIndent(t, blinkit, day, "", false, rows); rec.Code != http.StatusCreated {
			t.Fatalf("import %s: %d", day, rec.Code)
		}
	}

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/purchase-plans/"+dayA, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("plan: %d", rec.Code)
	}
	// The buy list must announce that it is missing demand, on the list itself.
	if body["complete"] != false {
		t.Error("a buy list with unmapped demand reported itself complete")
	}
	if got := body["unmappedRows"].(float64); got != 3 {
		t.Errorf("unmappedRows = %v, want 3", got)
	}

	// Resolve ONE row.
	_, ind := e.call(t, rbac.RoleAdmin, http.MethodGet, "/indents?date="+dayA, nil, "")
	indentID := ind["indents"].([]any)[0].(map[string]any)["id"].(string)
	_, qb := e.call(t, rbac.RoleAdmin, http.MethodGet, "/indents/"+indentID+"/quarantine", nil, "")
	rowID := qb["rows"].([]any)[0].(map[string]any)["id"].(string)

	rec, rb := e.call(t, rbac.RoleAdmin, http.MethodPost, "/quarantine/"+rowID+"/resolve",
		map[string]any{
			"newItem":     map[string]any{"productCode": "WASH-APPLE", "nameEn": "Washington Apple"},
			"purchaseUom": "piece", "packKg": 2,
		}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("resolve: %d %s", rec.Code, rec.Body.String())
	}
	if got := rb["rowsResolved"].(float64); got != 6 {
		t.Fatalf("rowsResolved = %v, want 6 (3 stores x 2 days from ONE click)", got)
	}

	// Both days must now be complete and carry the full demand: 3 stores x 2
	// packs x 2 pieces = 12 pieces each.
	for _, day := range []string{dayA, dayB} {
		_, pb := e.call(t, rbac.RoleAdmin, http.MethodGet, "/purchase-plans/"+day, nil, "")
		if pb["complete"] != true {
			t.Errorf("%s: still incomplete after the code was mapped", day)
		}
		lines := pb["lines"].([]any)
		if len(lines) != 1 {
			t.Fatalf("%s: %d buy lines, want 1", day, len(lines))
		}
		l := lines[0].(map[string]any)
		if l["baseUom"] != "piece" || l["inputs"].(map[string]any)["poQty"] != "12" {
			t.Errorf("%s: %v %v, want 12 piece", day, l["inputs"].(map[string]any)["poQty"], l["baseUom"])
		}
	}
}

// Mapping a code from the ITEM screen must have the same effect as resolving it
// in quarantine. Two doors, one decision — if the item-screen door leaves the
// demand quarantined, the operator sees a mapping that looks complete while the
// buy list stays short, which is the failure the completeness banner exists for.
func TestLinkingACodeFromTheItemScreenAdoptsItsDemand(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)

	day := "2026-11-01"
	rows := [][]any{indentHeader}
	for _, store := range []string{"JBP-01", "JBP-02"} {
		rows = append(rows, []any{store, "BLK-MYSTERY", "Mystery Melon", 3, "1 unit", 50})
	}
	if rec, _ := e.importIndent(t, blinkit, day, "", false, rows); rec.Code != http.StatusCreated {
		t.Fatalf("import: %d", rec.Code)
	}

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items",
		map[string]any{"productCode": "MELON", "nameEn": "Melon", "baseUom": "piece"}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create item: %d", rec.Code)
	}
	itemID := body["id"].(string)

	// The buy list is short until the code is mapped, and says so.
	_, pb := e.call(t, rbac.RoleAdmin, http.MethodGet, "/purchase-plans/"+day, nil, "")
	if pb["complete"] != false || pb["unmappedRows"].(float64) != 2 {
		t.Fatalf("before mapping: complete=%v rows=%v", pb["complete"], pb["unmappedRows"])
	}

	// Map it from the ITEM screen, not from quarantine.
	rec, lb := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items/"+itemID+"/channel-links",
		map[string]any{"channelId": blinkit, "channelCode": "BLK-MYSTERY",
			"channelName": "Mystery Melon", "purchaseUom": "piece", "packQty": "1"}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create link: %d %s", rec.Code, rec.Body.String())
	}
	if got := lb["rowsAdopted"].(float64); got != 2 {
		t.Fatalf("rowsAdopted = %v, want 2 — the waiting demand was left stranded", got)
	}

	_, pb = e.call(t, rbac.RoleAdmin, http.MethodGet, "/purchase-plans/"+day, nil, "")
	if pb["complete"] != true {
		t.Errorf("buy list still incomplete after mapping from the item screen")
	}
	lines := pb["lines"].([]any)
	if len(lines) != 1 {
		t.Fatalf("%d buy lines, want 1", len(lines))
	}
	l := lines[0].(map[string]any)
	if l["baseUom"] != "piece" || l["inputs"].(map[string]any)["poQty"] != "6" {
		t.Errorf("got %v %v, want 6 piece (2 stores x 3 x 1)", l["inputs"].(map[string]any)["poQty"], l["baseUom"])
	}
}
