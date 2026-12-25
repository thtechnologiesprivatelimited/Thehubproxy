package testsuites

// ADR 0007 Revision 2, in the client's own words: "we have 2 chilli orders with
// different names but they are the same order, and we map them as a single item
// green chilli — but one of them is in kg and one is in pieces, so under the
// same item we will show two purchase orders, one in piece and one in kg."
//
// That sentence is the whole feature, and until this file it had NO test. Every
// buy-list assertion in the suite reads `want 1`, so a change that collapsed the
// two units back into one line — dropping purchase_uom from a GROUP BY, or from
// the plan's UNIQUE key, where the last write silently wins — would have passed
// the entire suite while quietly halving somebody's chilli order.

import (
	"net/http"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// TestOneItemTwoChannelsTwoUnitsTwoBuyLines maps a Blinkit SKU sold by the kilo
// and a Flipkart SKU sold by the piece onto ONE item, and asserts the buy list
// shows both — one line per unit, each carrying only its own channel's demand.
func TestOneItemTwoChannelsTwoUnitsTwoBuyLines(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)
	flipkart := e.channelID(t, "FLIPKART")
	day := "2026-11-20"

	// The same produce, named differently and ordered in different units.
	// 2 stores x 5 kg = 10 kg from Blinkit.
	blinkitRows := [][]any{indentHeader}
	for _, store := range []string{"JBP-01", "JBP-02"} {
		blinkitRows = append(blinkitRows, []any{store, "BLK-CHILLI", "Green Chilli", 5, "kg", 40})
	}
	if rec, _ := e.importIndent(t, blinkit, day, "", false, blinkitRows); rec.Code != http.StatusCreated {
		t.Fatalf("blinkit import: %d", rec.Code)
	}
	// 2 stores x 3 packs of 1 piece = 6 pieces from Flipkart.
	flipkartRows := [][]any{indentHeader}
	for _, store := range []string{"JBP-01", "JBP-02"} {
		flipkartRows = append(flipkartRows, []any{store, "FLP-CHILLI-GRN", "Chilli Green", 3, "1 unit", 12})
	}
	if rec, _ := e.importIndent(t, flipkart, day, "", false, flipkartRows); rec.Code != http.StatusCreated {
		t.Fatalf("flipkart import: %d", rec.Code)
	}

	// ONE item — the operator does not think "these are two chillies".
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items",
		map[string]any{"productCode": "GREEN-CHILLI", "nameEn": "Green Chilli", "baseUom": "kg"}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create item: %d %s", rec.Code, rec.Body.String())
	}
	itemID := body["id"].(string)

	// Both SKUs map to it, each with the unit IT is bought in.
	for _, m := range []struct {
		channelID, code, name, uom, packQty string
	}{
		{blinkit, "BLK-CHILLI", "Green Chilli", "kg", "1"},
		{flipkart, "FLP-CHILLI-GRN", "Chilli Green", "piece", "1"},
	} {
		rec, lb := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items/"+itemID+"/channel-links",
			map[string]any{"channelId": m.channelID, "channelCode": m.code, "channelName": m.name,
				"purchaseUom": m.uom, "packQty": m.packQty}, "")
		if rec.Code != http.StatusCreated {
			t.Fatalf("link %s: %d %s", m.code, rec.Code, rec.Body.String())
		}
		if got := lb["rowsAdopted"].(float64); got != 2 {
			t.Fatalf("%s: rowsAdopted = %v, want 2", m.code, got)
		}
	}

	// The buy list: ONE item, TWO lines, one per unit.
	_, pb := e.call(t, rbac.RoleAdmin, http.MethodGet, "/purchase-plans/"+day, nil, "")
	if pb["complete"] != true {
		t.Errorf("buy list incomplete after both codes were mapped: unmapped=%v", pb["unmappedRows"])
	}
	lines := pb["lines"].([]any)
	if len(lines) != 2 {
		t.Fatalf("%d buy lines, want 2 — one item bought two ways must not collapse into one line", len(lines))
	}

	byUOM := map[string]map[string]any{}
	for _, l := range lines {
		m := l.(map[string]any)
		if m["itemId"] != itemID {
			t.Errorf("line %v belongs to a different item — the two units split the ITEM, which they must not", m["itemId"])
		}
		byUOM[m["baseUom"].(string)] = m
	}

	// Each unit carries only its own channel's demand. A line that summed both
	// would be a number in no unit at all.
	for uom, wantQty := range map[string]string{"kg": "10", "piece": "6"} {
		line, ok := byUOM[uom]
		if !ok {
			t.Errorf("no %s buy line; got units %v", uom, keysOf(byUOM))
			continue
		}
		if got := line["inputs"].(map[string]any)["poQty"]; got != wantQty {
			t.Errorf("%s line: poQty = %v, want %s", uom, got, wantQty)
		}
	}
}

func keysOf(m map[string]map[string]any) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return out
}
