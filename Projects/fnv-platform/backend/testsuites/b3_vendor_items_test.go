package testsuites

// Assigning items to a vendor, from the vendor's side.
//
// The same item_vendors set the item screen edits, read the other way round —
// because the truth is that one trader supplies forty things, and setting that
// up one item at a time is the slow path the client asked us to remove.

import (
	"net/http"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

func (e *env) vendorItems(t *testing.T, vendorID string) map[string]map[string]any {
	t.Helper()
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/vendors/"+vendorID+"/items", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("vendor items: %d %s", rec.Code, rec.Body.String())
	}
	out := map[string]map[string]any{}
	for _, i := range body["items"].([]any) {
		m := i.(map[string]any)
		out[m["nameEn"].(string)] = m
	}
	return out
}

// TestBulkAssignItemsToAVendor — the whole point: set a trader up in one pass.
func TestBulkAssignItemsToAVendor(t *testing.T) {
	e := newEnv(t)
	appleID, beansID, _ := e.seedCatalog(t)

	_, vBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Bulk Mandi", "type": "mandi", "phone": "9555580001"}, "")
	vendorID := vBody["id"].(string)

	// Every active item is listed, with whether this vendor supplies it — one
	// screen for both showing the assignment and adding to it.
	items := e.vendorItems(t, vendorID)
	if len(items) < 2 {
		t.Fatalf("expected the catalogue, got %d items", len(items))
	}
	if items["Apple"]["assigned"] != false {
		t.Error("nothing should be assigned yet")
	}

	rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors/"+vendorID+"/items",
		map[string]any{"assign": []string{appleID, beansID}}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("bulk assign: %d %s", rec.Code, rec.Body.String())
	}
	items = e.vendorItems(t, vendorID)
	if items["Apple"]["assigned"] != true || items["Beans"]["assigned"] != true {
		t.Fatal("both items should now be assigned")
	}

	// And the item screen agrees — one set, two views.
	rec, ib := e.call(t, rbac.RoleAdmin, http.MethodGet, "/items/"+appleID+"/vendors", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("item vendors: %d", rec.Code)
	}
	found := false
	for _, v := range ib["vendors"].([]any) {
		if v.(map[string]any)["vendorId"] == vendorID {
			found = true
		}
	}
	if !found {
		t.Error("the item screen does not show the assignment the vendor screen made")
	}

	// Unassigning removes it.
	e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors/"+vendorID+"/items",
		map[string]any{"unassign": []string{beansID}}, "")
	items = e.vendorItems(t, vendorID)
	if items["Beans"]["assigned"] != false {
		t.Error("beans should have been unassigned")
	}
	if items["Apple"]["assigned"] != true {
		t.Error("unassigning one must not touch the other")
	}
}

// TestOnlyOneVendorIsPreferredPerItem. Two vendors both claiming to be the
// usual supplier is a state no screen could resolve.
func TestOnlyOneVendorIsPreferredPerItem(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)

	_, aBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "First Mandi", "type": "mandi", "phone": "9555580002"}, "")
	_, bBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Second Mandi", "type": "mandi", "phone": "9555580003"}, "")
	first, second := aBody["id"].(string), bBody["id"].(string)

	// Preferring implies supplying — you cannot normally buy from somebody who
	// does not supply it.
	rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors/"+first+"/items",
		map[string]any{"prefer": []string{appleID}}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("prefer: %d %s", rec.Code, rec.Body.String())
	}
	items := e.vendorItems(t, first)
	if items["Apple"]["assigned"] != true || items["Apple"]["preferred"] != true {
		t.Fatalf("preferring must also assign: %v", items["Apple"])
	}

	// The second takes over; the first steps down without anyone unsetting it.
	rec, _ = e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors/"+second+"/items",
		map[string]any{"prefer": []string{appleID}}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("second prefer: %d %s", rec.Code, rec.Body.String())
	}
	if e.vendorItems(t, first)["Apple"]["preferred"] != false {
		t.Error("the previous usual supplier is still marked preferred — two cannot both be")
	}
	if e.vendorItems(t, second)["Apple"]["preferred"] != true {
		t.Error("the new usual supplier was not recorded")
	}

	// The buy screen sees the usual supplier first, and knows which it is.
	_, ib := e.call(t, rbac.RoleAdmin, http.MethodGet, "/items/"+appleID+"/vendors", nil, "")
	vendors := ib["vendors"].([]any)
	top := vendors[0].(map[string]any)
	if top["vendorId"] != second || top["preferred"] != true {
		t.Errorf("the usual supplier should lead the list, got %v", top)
	}
}

// TestAssignmentIsADeltaNotAReplacement. The list is the whole catalogue, so a
// replacement set would let somebody who filtered to "tomato" and saved
// unassign everything else.
func TestAssignmentIsADeltaNotAReplacement(t *testing.T) {
	e := newEnv(t)
	appleID, beansID, _ := e.seedCatalog(t)

	_, vBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Delta Mandi", "type": "mandi", "phone": "9555580004"}, "")
	vendorID := vBody["id"].(string)

	e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors/"+vendorID+"/items",
		map[string]any{"assign": []string{appleID, beansID}}, "")
	// A save that mentions only one item must leave the other alone.
	e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors/"+vendorID+"/items",
		map[string]any{"assign": []string{appleID}}, "")

	items := e.vendorItems(t, vendorID)
	if items["Beans"]["assigned"] != true {
		t.Error("an unmentioned item was unassigned — the save behaved as a replacement set")
	}
}
