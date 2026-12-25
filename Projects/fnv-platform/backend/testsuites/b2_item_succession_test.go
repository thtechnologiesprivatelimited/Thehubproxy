package testsuites

import (
	"net/http"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// Retiring an item has to take its marketplace codes with it.
//
// Left behind, a code on a retired item fails three ways at once: the order
// quarantines, resolving it returns "already linked to a different item", and
// auto-onboarding creates a duplicate rather than finding the survivor. That is
// how one watermelon became four in this tenant's real catalogue.
func TestRetiringAnItemCarriesItsCodesToTheSuccessor(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)

	// The survivor: what the retired pack-level SKU is consolidated into.
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items",
		map[string]any{"productCode": "MELON-KG", "nameEn": "Melon", "baseUom": "kg"}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create survivor: %d %s", rec.Code, rec.Body.String())
	}
	survivor := body["id"].(string)

	// The doomed per-SKU item, owning the code the marketplace actually sends.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/items",
		map[string]any{"productCode": "MELON-PACK", "nameEn": "Melon 1 Unit", "baseUom": "kg",
			"uomConversions": map[string]any{"1 unit": 2}}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create doomed: %d", rec.Code)
	}
	doomed := body["id"].(string)
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items/"+doomed+"/channel-links",
		map[string]any{"channelId": blinkit, "channelCode": "BLK-MELON"}, ""); rec.Code != http.StatusCreated {
		t.Fatal("link doomed item")
	}

	// Retire it, naming the survivor.
	rec, _ = e.call(t, rbac.RoleAdmin, http.MethodPatch, "/items/"+doomed,
		map[string]any{"status": "inactive", "replacedByItemId": survivor}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("retire: %d %s", rec.Code, rec.Body.String())
	}

	// The code must now belong to the survivor.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/items/"+survivor+"/channel-links", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("survivor links: %d", rec.Code)
	}
	links := body["links"].([]any)
	if len(links) != 1 || links[0].(map[string]any)["channelCode"].(string) != "BLK-MELON" {
		t.Fatalf("the code did not move to the survivor: %v", links)
	}

	// And the real proof: an order carrying the old code lands on the survivor
	// instead of quarantining. The survivor has no "1 unit" conversion, so the
	// importer learns it — the row must not be lost to a UOM it has not met.
	rec, body = e.importIndent(t, blinkit, "2026-09-01", "", false, [][]any{
		indentHeader,
		{"JBP-01", "BLK-MELON", "Melon 1 Unit", 3, "1 unit (2 kg)", 40},
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("import: %d %s", rec.Code, rec.Body.String())
	}
	s := body["summary"].(map[string]any)
	if s["matched"].(float64) != 1 || s["quarantined"].(float64) != 0 {
		t.Fatalf("the retired code should still match, got %v", s)
	}
}

// Guardrails: a succession that cannot be honoured must be refused outright
// rather than half-applied, since the codes move in the same transaction.
func TestSuccessionRefusesNonsense(t *testing.T) {
	e := newEnv(t)
	e.seedCatalog(t)

	mk := func(code, name string) string {
		rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items",
			map[string]any{"productCode": code, "nameEn": name, "baseUom": "kg"}, "")
		if rec.Code != http.StatusCreated {
			t.Fatalf("create %s: %d", code, rec.Code)
		}
		return body["id"].(string)
	}
	a, b := mk("SUCC-A", "A"), mk("SUCC-B", "B")

	// Itself.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch, "/items/"+a,
		map[string]any{"replacedByItemId": a}, ""); rec.Code != http.StatusBadRequest {
		t.Fatalf("self-replacement should be refused, got %d", rec.Code)
	}
	// A retired successor is no use: the codes would land somewhere that still
	// cannot match.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch, "/items/"+b,
		map[string]any{"status": "inactive"}, ""); rec.Code != http.StatusOK {
		t.Fatal("retire b")
	}
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch, "/items/"+a,
		map[string]any{"replacedByItemId": b}, ""); rec.Code != http.StatusBadRequest {
		t.Fatalf("an inactive successor should be refused, got %d", rec.Code)
	}
}
