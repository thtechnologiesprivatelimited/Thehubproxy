package testsuites

// Improvement #6: a variety must not collapse into its generic parent.
//
// Five mango varieties — Kesar, Alphonso, Sindhura, Safeda, Totapuri — were all
// being suggested onto one generic "Mango". They are different products with
// different prices, grades and vendors; merging them gives one stock pool and
// one line on the buy list, and makes purchasing impossible to manage.
//
// The cause was general rather than mango-specific: an item whose every word
// appears in a more specific imported name ("Mango" inside "Kesar Mango") was
// ranked as a confident match. The same fault offered "Banana" for "Baby
// Robusta Banana" and "Apple" for "Apple Red Delicious", which is why this is
// fixed by ranking rather than by a list of known varieties.

import (
	"net/http"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

func TestVarietyDoesNotCollapseIntoItsGenericParent(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)

	// The catalogue has the generic only.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items",
		map[string]any{"productCode": "MANGO", "nameEn": "Mango", "baseUom": "kg"}, ""); rec.Code != http.StatusCreated {
		t.Fatal("seed generic Mango")
	}

	day := "2026-12-30"
	rows := [][]any{indentHeader}
	for _, v := range []string{"Kesar Mango", "Alphonso Mango", "Sindhura Mango"} {
		rows = append(rows, []any{"JBP-01", "BLK-" + v[:6], v, 5, "kg", 90})
	}
	if rec, _ := e.importIndent(t, blinkit, day, "", false, rows); rec.Code != http.StatusCreated {
		t.Fatalf("import: %d", rec.Code)
	}

	_, ind := e.call(t, rbac.RoleAdmin, http.MethodGet, "/indents?date="+day, nil, "")
	indentID := ind["indents"].([]any)[0].(map[string]any)["id"].(string)
	_, qb := e.call(t, rbac.RoleAdmin, http.MethodGet, "/indents/"+indentID+"/quarantine", nil, "")

	checked := 0
	for _, r := range qb["rows"].([]any) {
		row := r.(map[string]any)
		sugg, _ := row["suggestions"].([]any)
		if len(sugg) == 0 {
			continue // no suggestion at all is a safe outcome here
		}
		checked++
		top := sugg[0].(map[string]any)
		// The generic may still be OFFERED — it is genuinely related — but it
		// must not be offered as something to accept without thinking.
		if top["nameEn"] == "Mango" && top["confident"] == true {
			t.Errorf("%v: generic Mango offered as a confident match — that is how five varieties become one item",
				row["itemName"])
		}
		if top["nameEn"] == "Mango" {
			extra, _ := top["extraWords"].([]any)
			if len(extra) == 0 {
				t.Errorf("%v: the generic was offered without naming the qualifier that distinguishes it",
					row["itemName"])
			}
		}
	}
	if checked == 0 {
		t.Fatal("no suggestions were produced, so nothing was actually verified")
	}
}

// The same rule must not break the matches that SHOULD be confident: a genuine
// word-order difference is still a one-click accept.
func TestWordOrderMatchStaysConfident(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items",
		map[string]any{"productCode": "GREEN-CHILLI-V", "nameEn": "Green Chilli", "baseUom": "kg"}, ""); rec.Code != http.StatusCreated {
		t.Fatal("seed Green Chilli")
	}
	day := "2026-12-31"
	if rec, _ := e.importIndent(t, blinkit, day, "", false, [][]any{
		indentHeader,
		{"JBP-01", "BLK-CHILLI-REV", "Chilli Green", 4, "kg", 40},
	}); rec.Code != http.StatusCreated {
		t.Fatalf("import: %d", rec.Code)
	}
	_, ind := e.call(t, rbac.RoleAdmin, http.MethodGet, "/indents?date="+day, nil, "")
	indentID := ind["indents"].([]any)[0].(map[string]any)["id"].(string)
	_, qb := e.call(t, rbac.RoleAdmin, http.MethodGet, "/indents/"+indentID+"/quarantine", nil, "")
	rows := qb["rows"].([]any)
	if len(rows) == 0 {
		t.Fatal("nothing quarantined")
	}
	sugg := rows[0].(map[string]any)["suggestions"].([]any)
	if len(sugg) == 0 {
		t.Fatal("no suggestion for a pure word-order difference")
	}
	top := sugg[0].(map[string]any)
	if top["nameEn"] != "Green Chilli" || top["confident"] != true {
		t.Errorf("word-order match: got %v confident=%v, want Green Chilli confident",
			top["nameEn"], top["confident"])
	}
}

// Mapping a code teaches the system the file's WORDING, not just the code.
//
// The code alone only helps when the same channel sends the same code again.
// Marketplaces re-issue codes and different channels list the same produce
// under the same wording, so the name is the part that generalises: once
// somebody has said "Chilli Green is Green Chilli", another channel sending
// that wording under its own code should match without a second decision.
//
// This is remembering a human's identification, not guessing at one.
func TestMappingLearnsTheFileWordingAsAnAlias(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)
	flipkart := e.channelID(t, "FLIPKART")
	day := "2027-01-05"

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items",
		map[string]any{"productCode": "ALIAS-LEARN", "nameEn": "Green Chilli", "baseUom": "kg"}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create item: %d", rec.Code)
	}
	itemID := body["id"].(string)

	// Blinkit sends its own wording under its own code; a human maps it.
	if rec, _ := e.importIndent(t, blinkit, day, "", false, [][]any{
		indentHeader,
		{"JBP-01", "BLK-ALIAS-1", "Chilli Green Long", 5, "kg", 40},
	}); rec.Code != http.StatusCreated {
		t.Fatalf("blinkit import: %d", rec.Code)
	}
	_, ind := e.call(t, rbac.RoleAdmin, http.MethodGet, "/indents?date="+day, nil, "")
	indentID := ind["indents"].([]any)[0].(map[string]any)["id"].(string)
	_, qb := e.call(t, rbac.RoleAdmin, http.MethodGet, "/indents/"+indentID+"/quarantine", nil, "")
	rowID := qb["rows"].([]any)[0].(map[string]any)["id"].(string)
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/quarantine/"+rowID+"/resolve",
		map[string]any{"itemId": itemID, "purchaseUom": "kg"}, ""); rec.Code != http.StatusOK {
		t.Fatalf("resolve: %d", rec.Code)
	}

	// The decision is now remembered as an alias. Read from the LIST endpoint:
	// there is no GET /items/{id} (405), which is why an earlier version of this
	// test reported a working feature as broken.
	_, list := e.call(t, rbac.RoleAdmin, http.MethodGet, "/items?q=Green+Chilli", nil, "")
	var aliases []any
	for _, it := range list["items"].([]any) {
		if it.(map[string]any)["id"] == itemID {
			aliases, _ = it.(map[string]any)["aliases"].([]any)
		}
	}
	found := false
	for _, a := range aliases {
		if a == "Chilli Green Long" {
			found = true
		}
	}
	if !found {
		t.Fatalf("the mapped wording was not learned: aliases=%v", aliases)
	}

	// So FLIPKART sending the same wording under ITS own code matches with no
	// second decision — the whole point.
	day2 := "2027-01-06"
	if rec, _ := e.importIndent(t, flipkart, day2, "", false, [][]any{
		indentHeader,
		{"JBP-01", "FLP-DIFFERENT-CODE", "Chilli Green Long", 3, "kg", 42},
	}); rec.Code != http.StatusCreated {
		t.Fatalf("flipkart import: %d", rec.Code)
	}
	_, pb := e.call(t, rbac.RoleAdmin, http.MethodGet, "/purchase-plans/"+day2, nil, "")
	if pb["unmappedRows"].(float64) != 0 {
		t.Errorf("a second channel using the same wording still quarantined: unmapped=%v",
			pb["unmappedRows"])
	}
}
