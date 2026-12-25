package testsuites

// A pack weight per marketplace.
//
// The item carries one nominal pack weight, and it feeds exactly one thing: the
// packing screen flags a packed weight outside nominal ± variance. But the
// marketplaces do not agree about the same produce — for one avocado Blinkit
// sells "1 piece (150-200 g)" and Flipkart "1.0Units(140-170g)". A single figure
// covering both needs a tolerance wide enough to flag nothing, so the check
// existed and could never fire usefully.
//
// Work orders are already packed per store AND channel, so the packer is working
// to one marketplace's spec at a time and the weight belongs on the mapping.

import (
	"net/http"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

func (e *env) linkIDFor(t *testing.T, itemID string) string {
	t.Helper()
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/items/"+itemID+"/channel-links", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("links: %d", rec.Code)
	}
	links := body["links"].([]any)
	if len(links) == 0 {
		t.Fatal("item has no channel links")
	}
	return links[0].(map[string]any)["id"].(string)
}

// TestChannelPackWeightIsKeptAndReturned — stored per mapping, and readable, so
// the screen can show which marketplace expects what.
func TestChannelPackWeightIsKeptAndReturned(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)
	linkID := e.linkIDFor(t, appleID)

	// Absent to begin with: most produce weighs the same everywhere.
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/items/"+appleID+"/channel-links", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("links: %d", rec.Code)
	}
	first := body["links"].([]any)[0].(map[string]any)
	if _, ok := first["nominalPackWeight"]; !ok {
		t.Fatal("the link does not report nominalPackWeight at all — the screen would render a blank cell")
	}
	if first["nominalPackWeight"] != nil {
		t.Errorf("a fresh mapping starts with a weight: %v", first["nominalPackWeight"])
	}

	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch,
		"/items/"+appleID+"/channel-links/"+linkID,
		map[string]any{"purchaseUom": "kg", "packQty": "2", "nominalPackWeight": "0.175"}, ""); rec.Code != http.StatusOK {
		t.Fatalf("setting the channel weight: %d %s", rec.Code, rec.Body.String())
	}
	_, after := e.call(t, rbac.RoleAdmin, http.MethodGet, "/items/"+appleID+"/channel-links", nil, "")
	if got := after["links"].([]any)[0].(map[string]any)["nominalPackWeight"]; got != "0.175" {
		t.Errorf("channel weight = %v, want 0.175", got)
	}

	// Omitting the field leaves it alone — an edit that only changes the unit
	// must not silently wipe the weight somebody set.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch,
		"/items/"+appleID+"/channel-links/"+linkID,
		map[string]any{"purchaseUom": "kg", "packQty": "2"}, ""); rec.Code != http.StatusOK {
		t.Fatalf("unit-only edit: %d", rec.Code)
	}
	_, kept := e.call(t, rbac.RoleAdmin, http.MethodGet, "/items/"+appleID+"/channel-links", nil, "")
	if got := kept["links"].([]any)[0].(map[string]any)["nominalPackWeight"]; got != "0.175" {
		t.Errorf("a unit-only edit wiped the weight: %v", got)
	}

	// An empty string clears it back to the item's own figure.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch,
		"/items/"+appleID+"/channel-links/"+linkID,
		map[string]any{"purchaseUom": "kg", "packQty": "2", "nominalPackWeight": ""}, ""); rec.Code != http.StatusOK {
		t.Fatalf("clearing the weight: %d", rec.Code)
	}
	_, cleared := e.call(t, rbac.RoleAdmin, http.MethodGet, "/items/"+appleID+"/channel-links", nil, "")
	if got := cleared["links"].([]any)[0].(map[string]any)["nominalPackWeight"]; got != nil {
		t.Errorf("clearing left %v", got)
	}
}
