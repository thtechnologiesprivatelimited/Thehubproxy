package testsuites

// Creating an item WITH its channel mappings, in one act.
//
// The client's complaint was that mapping was "making single step work to
// double". The first fix let the create form carry one mapping — which only
// moved the seam: a product sold on Blinkit AND Flipkart still had to be
// created with one code and then hunted down again to add the other.
//
// Carrying a LIST raises a question one mapping never had: what happens when
// the third code turns out to belong to another product? Written as separate
// statements the answer is "the item exists, half-mapped, while the screen
// shows an error" — an outcome nobody chose and nothing cleans up. The
// mappings therefore share the item's transaction, and these tests pin that
// down, because it is invisible in every green build: the happy path passes
// either way.

import (
	"net/http"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// TestCreateItemWithSeveralChannelLinks maps two marketplaces onto one new item
// in a single request, and checks each keeps its own purchase unit.
func TestCreateItemWithSeveralChannelLinks(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)
	flipkart := e.channelID(t, "FLIPKART")

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "MULTI-CHILLI", "nameEn": "Green Chilli", "baseUom": "kg",
		"channelLinks": []map[string]any{
			{"channelId": blinkit, "channelCode": "BLK-CHILLI"},
			// Bought by the piece on this channel — ADR 0007 rev 2's whole point.
			// The pack size is required with it: the item is weighed, so nothing
			// but a person can say how many pieces one ordered unit holds, and
			// without it the quantity would be converted to kilos and labelled
			// "piece" (see TestMappingInANonBaseUnitNeedsThePackSize).
			{"channelId": flipkart, "channelCode": "FLP-CHILLI", "purchaseUom": "piece", "packQty": "3"},
		},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create with two links: %d %s", rec.Code, rec.Body.String())
	}
	itemID, _ := body["id"].(string)
	if itemID == "" {
		t.Fatal("no item id returned")
	}

	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/items/"+itemID+"/channel-links", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("list links: %d %s", rec.Code, rec.Body.String())
	}
	links, _ := body["links"].([]any)
	if len(links) != 2 {
		t.Fatalf("want 2 links on the one item, got %d", len(links))
	}

	// The unit has to come BACK, not merely be stored: it is the only way an
	// operator can see that a mapping buys in pieces and correct it if wrong.
	units := map[string]string{}
	for _, l := range links {
		m := l.(map[string]any)
		u, ok := m["purchaseUom"].(string)
		if !ok {
			t.Fatalf("link %v has no purchaseUom field — the unit is invisible to the UI", m["channelCode"])
		}
		units[m["channelCode"].(string)] = u
	}
	if units["FLP-CHILLI"] != "piece" {
		t.Errorf("flipkart link should buy in piece, got %q", units["FLP-CHILLI"])
	}
	if units["BLK-CHILLI"] != "" {
		t.Errorf("blinkit link should fall back to the item's own unit, got %q", units["BLK-CHILLI"])
	}
}

// TestCreateItemRollsBackWhenALinkConflicts is the one that matters. A later
// mapping colliding with an existing product must leave NOTHING behind — no
// item, and none of the mappings that had already succeeded.
func TestCreateItemRollsBackWhenALinkConflicts(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)
	flipkart := e.channelID(t, "FLIPKART")

	// An existing product already owns the Flipkart code.
	rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "FIRST-ITEM", "nameEn": "First Item", "baseUom": "kg",
		"channelLinks": []map[string]any{{"channelId": flipkart, "channelCode": "FLP-TAKEN"}},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("seed item: %d %s", rec.Code, rec.Body.String())
	}

	// Now create a second item whose FIRST mapping is fine and whose SECOND
	// collides. Order matters: the first must already have been written when
	// the refusal happens, so a missing rollback shows up as an orphan.
	rec, _ = e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "SECOND-ITEM", "nameEn": "Second Item", "baseUom": "kg",
		"channelLinks": []map[string]any{
			{"channelId": blinkit, "channelCode": "BLK-FRESH"},
			{"channelId": flipkart, "channelCode": "FLP-TAKEN"},
		},
	}, "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("colliding link should 409, got %d %s", rec.Code, rec.Body.String())
	}

	// No item.
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/items?includeInactive=1", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("list items: %d", rec.Code)
	}
	for _, it := range body["items"].([]any) {
		if it.(map[string]any)["productCode"] == "SECOND-ITEM" {
			t.Fatal("the refused create left a half-made item behind")
		}
	}

	// And no orphan mapping. Proven by mapping the same code again: if the
	// rolled-back link survived, this 409s.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "THIRD-ITEM", "nameEn": "Third Item", "baseUom": "kg",
		"channelLinks": []map[string]any{{"channelId": blinkit, "channelCode": "BLK-FRESH"}},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("BLK-FRESH should be free after the rollback, got %d %s", rec.Code, rec.Body.String())
	}
}

// TestCreateItemRejectsTheSameCodeTwice guards the message as much as the
// status. The naive failure names the item currently being created as the
// conflicting owner, sending the operator to look for a product that does not
// exist yet.
func TestCreateItemRejectsTheSameCodeTwice(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "DUP-ITEM", "nameEn": "Dup Item", "baseUom": "kg",
		"channelLinks": []map[string]any{
			{"channelId": blinkit, "channelCode": "BLK-DUP"},
			// Same code, different case — the form would not look wrong.
			{"channelId": blinkit, "channelCode": "blk-dup"},
		},
	}, "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("duplicate code on one form should 409, got %d %s", rec.Code, rec.Body.String())
	}
	msg, _ := body["error"].(string)
	if msg == "" {
		msg, _ = body["message"].(string)
	}
	if !contains(msg, "twice") {
		t.Errorf("message should say the code is listed twice on the form, got %q", msg)
	}
	if contains(msg, "already mapped to a different item") {
		t.Errorf("message blames a phantom other item: %q", msg)
	}
}

// TestCreateItemWithNoLinksIsLegitimate — a product nothing lists yet is a
// normal thing to create, and must not be forced through a mapping.
func TestCreateItemWithNoLinksIsLegitimate(t *testing.T) {
	e := newEnv(t)
	e.seedCatalog(t)

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "SOLO-ITEM", "nameEn": "Solo Item", "baseUom": "kg",
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create without links: %d %s", rec.Code, rec.Body.String())
	}
	itemID := body["id"].(string)

	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/items/"+itemID+"/channel-links", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("list links: %d", rec.Code)
	}
	if links, _ := body["links"].([]any); len(links) != 0 {
		t.Fatalf("want no links, got %d", len(links))
	}
}

// TestMappingInANonBaseUnitNeedsThePackSize closes the third door into the same
// bug. Quarantine's resolve and the buying-units screen both refuse a purchase
// unit with no pack size; the item screen and the create-item form let it
// through, storing a mapping that converts quantities to kilos and calls them
// pieces.
func TestMappingInANonBaseUnitNeedsThePackSize(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)

	// Creating an item with a piece mapping and no pack size.
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "GUARD-ITEM", "nameEn": "Guard Item", "baseUom": "kg",
		"channelLinks": []map[string]any{
			{"channelId": blinkit, "channelCode": "BLK-GUARD", "purchaseUom": "piece"},
		},
	}, "")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("a piece mapping with no pack size must be refused, got %d %s",
			rec.Code, rec.Body.String())
	}
	if msg, _ := body["error"].(string); !contains(msg, "pack size") {
		t.Errorf("the refusal should say what is missing, got %q", msg)
	}

	// And nothing was created — the whole request is one transaction.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/items?includeInactive=1", nil, "")
	for _, it := range body["items"].([]any) {
		if it.(map[string]any)["productCode"] == "GUARD-ITEM" {
			t.Fatal("the refused create left an item behind")
		}
	}

	// The same mapping WITH a pack size is fine.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "GUARD-OK", "nameEn": "Guard Ok", "baseUom": "kg",
		"channelLinks": []map[string]any{
			{"channelId": blinkit, "channelCode": "BLK-GUARD-OK", "purchaseUom": "piece", "packQty": "5"},
		},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("a piece mapping WITH a pack size must be accepted, got %d %s",
			rec.Code, rec.Body.String())
	}

	// Adding one later, from the item screen, is guarded the same way.
	itemID := body["id"].(string)
	rec, _ = e.call(t, rbac.RoleAdmin, http.MethodPost, "/items/"+itemID+"/channel-links",
		map[string]any{"channelId": blinkit, "channelCode": "BLK-GUARD-LATER", "purchaseUom": "pack"}, "")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("adding a pack mapping with no pack size must be refused, got %d %s",
			rec.Code, rec.Body.String())
	}
}
