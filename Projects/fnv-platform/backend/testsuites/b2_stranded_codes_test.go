package testsuites

// Channel codes stranded on a deactivated item.
//
// Found on the client's own preview data, where it had already done its damage:
// "Betel Leaves" and "betel leaves" existed side by side, as did two Avocados.
// The operator had deactivated the originals, every later import dropped their
// orders into quarantine (the importer only matches ACTIVE items), and every
// attempt to map the code to a live item was refused with "this code is already
// linked to a different item" — the retired item still held it.
//
// Quarantine said unmapped, resolving said already mapped, and the only way
// forward on screen was to invent a second item. The duplicate-item problem the
// whole mapping feature exists to prevent, manufactured by the mapping feature.

import (
	"net/http"
	"strings"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// openQuarantineRow returns the id of the first open row on an indent, or "".
func (e *env) openQuarantineRow(t *testing.T, indentID string) string {
	t.Helper()
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/indents/"+indentID+"/quarantine", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("quarantine list: %d %s", rec.Code, rec.Body.String())
	}
	rows, _ := body["rows"].([]any)
	if len(rows) == 0 {
		return ""
	}
	return rows[0].(map[string]any)["id"].(string)
}

// TestDeactivatedItemGivesUpItsChannelCode walks the exact sequence that
// stranded the client: map a code, retire the item, watch the next file
// quarantine, then map the code somewhere live.
func TestDeactivatedItemGivesUpItsChannelCode(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)
	day := "2026-12-01"

	// The original item, mapped to the marketplace's code.
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "BETEL-LEAVES", "nameEn": "Betel Leaves", "baseUom": "kg",
		"channelLinks": []map[string]any{{"channelId": blinkit, "channelCode": "10083803"}},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create original: %d %s", rec.Code, rec.Body.String())
	}
	original := body["id"].(string)

	// Retired — the operator tidying up the catalogue.
	rec, _ = e.call(t, rbac.RoleAdmin, http.MethodPatch, "/items/"+original,
		map[string]any{"status": "inactive"}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("deactivate: %d %s", rec.Code, rec.Body.String())
	}

	// The next file arrives. The code no longer matches, so it quarantines —
	// this part is correct and stays.
	rows := [][]any{indentHeader, {"JBP-01", "10083803", "Betel Leaves(Pack)", 5, "kg", 40}}
	rec, body = e.importIndent(t, blinkit, day, "", false, rows)
	if rec.Code != http.StatusCreated {
		t.Fatalf("import: %d %s", rec.Code, rec.Body.String())
	}
	indentID := body["indentId"].(string)
	rowID := e.openQuarantineRow(t, indentID)
	if rowID == "" {
		t.Fatal("the order should have quarantined once the item was retired")
	}

	// A live item to map it to — in the client's case a hand-made duplicate,
	// here just the item they should have been able to choose all along.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "BETEL-LEAVES-LIVE", "nameEn": "Betel Leaves Fresh", "baseUom": "kg",
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create live item: %d %s", rec.Code, rec.Body.String())
	}
	live := body["id"].(string)

	// THE fix: this used to 409 with nowhere to go.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/quarantine/"+rowID+"/resolve",
		map[string]any{"itemId": live}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("resolving a code held by a RETIRED item must succeed, got %d %s",
			rec.Code, rec.Body.String())
	}
	// Taking a code off another item is not something to do silently.
	if got, _ := body["movedFrom"].(string); got != "Betel Leaves" {
		t.Errorf("the response should name the retired item the code came from, got %q", got)
	}

	// And the code now genuinely belongs to the live item: the next file
	// matches it instead of quarantining again.
	rows2 := [][]any{indentHeader, {"JBP-01", "10083803", "Betel Leaves(Pack)", 7, "kg", 40}}
	rec, body = e.importIndent(t, blinkit, "2026-12-02", "", false, rows2)
	if rec.Code != http.StatusCreated {
		t.Fatalf("second import: %d %s", rec.Code, rec.Body.String())
	}
	if again := e.openQuarantineRow(t, body["indentId"].(string)); again != "" {
		t.Error("the code should now match the live item rather than quarantining again")
	}
}

// TestActiveItemKeepsItsChannelCode is the other half. A code held by a LIVE
// item is a real collision between two products and must NOT be taken — but the
// refusal has to name the holder, which is the whole reason the old message was
// useless.
func TestActiveItemKeepsItsChannelCode(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)

	rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "HOLDER-ITEM", "nameEn": "Holder Item", "baseUom": "kg",
		"channelLinks": []map[string]any{{"channelId": blinkit, "channelCode": "BLK-HELD"}},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create holder: %d %s", rec.Code, rec.Body.String())
	}

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "OTHER-ITEM", "nameEn": "Other Item", "baseUom": "kg",
		"channelLinks": []map[string]any{{"channelId": blinkit, "channelCode": "BLK-HELD"}},
	}, "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("a LIVE item must keep its code, got %d %s", rec.Code, rec.Body.String())
	}
	msg, _ := body["error"].(string)
	if msg == "" {
		msg, _ = body["message"].(string)
	}
	// Naming the holder is the point: "a different item" told the operator
	// nothing they could act on, because it is by definition not the item in
	// front of them.
	if !strings.Contains(msg, "Holder Item") || !strings.Contains(msg, "HOLDER-ITEM") {
		t.Errorf("the refusal must name the item holding the code, got %q", msg)
	}
}

// TestReactivatingDoesNotStealTheCodeBack — once a retired item has given a code
// up, bringing it back must not silently take the code away from the item now
// using it.
func TestReactivatingDoesNotStealTheCodeBack(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "OLD-ITEM", "nameEn": "Old Item", "baseUom": "kg",
		"channelLinks": []map[string]any{{"channelId": blinkit, "channelCode": "BLK-MOVE"}},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create old: %d", rec.Code)
	}
	old := body["id"].(string)
	e.call(t, rbac.RoleAdmin, http.MethodPatch, "/items/"+old, map[string]any{"status": "inactive"}, "")

	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "NEW-ITEM", "nameEn": "New Item", "baseUom": "kg",
		"channelLinks": []map[string]any{{"channelId": blinkit, "channelCode": "BLK-MOVE"}},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("the retired item should have given the code up, got %d %s", rec.Code, rec.Body.String())
	}
	newItem := body["id"].(string)

	// Bring the old one back.
	rec, _ = e.call(t, rbac.RoleAdmin, http.MethodPatch, "/items/"+old, map[string]any{"status": "active"}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("reactivate: %d", rec.Code)
	}

	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/items/"+newItem+"/channel-links", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("list links: %d", rec.Code)
	}
	links, _ := body["links"].([]any)
	if len(links) != 1 {
		t.Fatalf("the code must stay with the item now using it, got %d links", len(links))
	}

	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/items/"+old+"/channel-links", nil, "")
	if oldLinks, _ := body["links"].([]any); len(oldLinks) != 0 {
		t.Errorf("the reactivated item should not have taken the code back, got %d links", len(oldLinks))
	}
}

// releaseDay publishes the day's buying list to the buyers.
//
// The plan is still built automatically when an indent is imported, but it stays
// off the phones until somebody releases it — so any test that reads the buyer's
// progress has to release first, exactly as a real morning now does.
func (e *env) releaseDay(t *testing.T, day string) {
	t.Helper()
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/purchase-plans/"+day+"/release",
		map[string]any{"evenThoughIncomplete": true}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("release %s: %d %v", day, rec.Code, body)
	}
}
