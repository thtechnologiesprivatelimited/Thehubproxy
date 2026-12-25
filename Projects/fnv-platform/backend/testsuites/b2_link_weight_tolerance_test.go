package testsuites

// The tolerance belongs with the weight it bounds, per channel.
//
// From the real 2026-08 indents: bottle gourd is 500 g nominal on both
// marketplaces, but Blinkit accepts 400-600 g (±20%) and Flipkart wants
// 475-525 (±5%). With one tolerance on the item, 20% never fires for Flipkart
// and 5% fires on nearly every legitimate Blinkit gourd — a check that is
// either absent or noise, and noise is worse because the floor learns to
// dismiss it.
//
// Also pins a bug found while adding it: linkInput accepted nominalPackWeight
// but the INSERT never listed the column, so a weight set while MAPPING a code
// was silently dropped and only stuck if you re-opened the link and saved.

import (
	"net/http"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

func TestChannelLinkKeepsItsOwnWeightAndTolerance(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)
	flipkart := e.channelID(t, "FLIPKART")

	// One gourd, mapped to both marketplaces in the same act that creates it.
	_, item := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "BGRD", "nameEn": "Bottle Gourd", "baseUom": "piece",
		"catchWeight": true, "nominalPackWeight": "0.5", "weightVariancePct": "20",
		"channelLinks": []map[string]any{
			{"channelId": blinkit, "channelCode": "BLK-BGRD", "purchaseUom": "piece",
				"packQty": "1", "nominalPackWeight": "0.5", "weightVariancePct": "20"},
			{"channelId": flipkart, "channelCode": "FK-BGRD", "purchaseUom": "piece",
				"packQty": "1", "nominalPackWeight": "0.5", "weightVariancePct": "5"},
		},
	}, "")
	itemID, _ := item["id"].(string)
	if itemID == "" {
		t.Fatalf("item create failed: %v", item)
	}

	_, got := e.call(t, rbac.RoleAdmin, http.MethodGet, "/items/"+itemID+"/channel-links", nil, "")
	byCode := map[string]map[string]any{}
	for _, raw := range got["links"].([]any) {
		l := raw.(map[string]any)
		byCode[l["channelCode"].(string)] = l
	}

	// Set at MAPPING time, not only on a later edit — the dropped-column bug.
	if w := byCode["BLK-BGRD"]["nominalPackWeight"]; w != "0.5" {
		t.Errorf("Blinkit pack weight = %v, want 0.5 — set while mapping, not silently dropped", w)
	}
	// And the two tolerances stay apart.
	if v := byCode["BLK-BGRD"]["weightVariancePct"]; v != "20" {
		t.Errorf("Blinkit tolerance = %v, want 20", v)
	}
	if v := byCode["FK-BGRD"]["weightVariancePct"]; v != "5" {
		t.Errorf("Flipkart tolerance = %v, want 5 — its spec is four times tighter "+
			"than Blinkit's on an identical nominal weight", v)
	}
}

// A link with no figures of its own still falls back to the item's, so nothing
// changes for the many products whose spec is the same everywhere.
func TestChannelLinkWithoutFiguresFallsBackToTheItem(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)

	_, item := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "PLAIN", "nameEn": "Plain Gourd", "baseUom": "piece",
		"catchWeight": true, "nominalPackWeight": "0.4", "weightVariancePct": "12",
		"channelLinks": []map[string]any{
			{"channelId": blinkit, "channelCode": "BLK-PLAIN", "purchaseUom": "piece", "packQty": "1"},
		},
	}, "")
	itemID, _ := item["id"].(string)

	_, got := e.call(t, rbac.RoleAdmin, http.MethodGet, "/items/"+itemID+"/channel-links", nil, "")
	l := got["links"].([]any)[0].(map[string]any)
	if l["nominalPackWeight"] != nil || l["weightVariancePct"] != nil {
		t.Errorf("an unset link should stay null and inherit, got weight=%v tolerance=%v",
			l["nominalPackWeight"], l["weightVariancePct"])
	}
}
