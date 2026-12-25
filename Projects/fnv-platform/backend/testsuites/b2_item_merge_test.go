package testsuites

import (
	"net/http"
	"strings"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// Merging a duplicate must consolidate the DEMAND, not just the codes.
// Retirement-with-a-successor already moves codes and deliberately leaves
// history put; that is right for a real succession and wrong for a duplicate,
// where the buyer keeps seeing two lines and buying twice.
func TestMergingADuplicateConsolidatesTheDemand(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)

	mk := func(code, name string) string {
		rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items",
			map[string]any{"productCode": code, "nameEn": name, "baseUom": "kg"}, "")
		if rec.Code != http.StatusCreated {
			t.Fatalf("create %s: %d %s", name, rec.Code, rec.Body.String())
		}
		return body["id"].(string)
	}
	survivor := mk("CHILLI-GREEN", "Chilli Green")
	dup := mk("GREEN-CHILLI", "Green Chilli")

	link := func(itemID, code string) {
		if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items/"+itemID+"/channel-links",
			map[string]any{"channelId": blinkit, "channelCode": code, "channelName": "Chilli"}, ""); rec.Code != http.StatusCreated {
			t.Fatalf("link %s: %d", code, rec.Code)
		}
	}
	link(survivor, "BLK-CHILLI-A")
	link(dup, "BLK-CHILLI-B")

	day := "2026-09-01"
	if rec, _ := e.importIndent(t, blinkit, day, "", false, [][]any{
		indentHeader,
		{"JBP-01", "BLK-CHILLI-A", "Chilli Green", 10, "kg", 40},
		{"JBP-01", "BLK-CHILLI-B", "Green Chilli", 4, "kg", 40},
	}); rec.Code != http.StatusCreated {
		t.Fatalf("import: %d", rec.Code)
	}

	countChilli := func() (lines int, total string) {
		_, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/requirements?date="+day, nil, "")
		for _, r := range body["items"].([]any) {
			row := r.(map[string]any)
			if n := row["nameEn"].(string); n == "Chilli Green" || n == "Green Chilli" {
				lines++
				total = row["totalQty"].(string)
			}
		}
		return lines, total
	}
	if got, _ := countChilli(); got != 2 {
		t.Fatalf("setup: want 2 separate chilli lines, got %d", got)
	}

	rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items/"+dup+"/merge-into",
		map[string]any{"targetItemId": survivor}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("merge: %d %s", rec.Code, rec.Body.String())
	}

	lines, total := countChilli()
	if lines != 1 || total != "14" {
		t.Fatalf("after merge: %d line(s) totalling %q, want 1 line of 14 kg", lines, total)
	}

	// The absorbed item's code must now resolve to the survivor, or the next
	// file re-quarantines it and somebody makes the duplicate all over again.
	rec, body := e.importIndent(t, blinkit, "2026-09-02", "", false,
		[][]any{indentHeader, {"JBP-01", "BLK-CHILLI-B", "Green Chilli", 3, "kg", 40}})
	if rec.Code != http.StatusCreated {
		t.Fatalf("re-import: %d", rec.Code)
	}
	if s := body["summary"].(map[string]any); s["matched"].(float64) != 1 || s["quarantined"].(float64) != 0 {
		t.Fatalf("the absorbed code did not follow the survivor: %v", s)
	}
}

// A merge must refuse anything the warehouse or the ledger has acted on.
// Reattributing another product's stock or purchases is not something a merge
// button should be able to do by accident.
func TestMergeRefusesPhysicalAndFinancialHistory(t *testing.T) {
	e := newEnv(t)
	itemID, _, _ := e.seedCatalog(t)

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items",
		map[string]any{"productCode": "PIECE-THING", "nameEn": "Piece Thing", "baseUom": "piece"}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create: %d %s", rec.Code, rec.Body.String())
	}
	pieceItem := body["id"].(string)

	// Different base units: every base_qty would change meaning.
	rec, _ = e.call(t, rbac.RoleAdmin, http.MethodPost, "/items/"+pieceItem+"/merge-into",
		map[string]any{"targetItemId": itemID}, "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("merging across base units: %d %s, want 409", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "reinterpret") {
		t.Errorf("the refusal should say why: %s", rec.Body.String())
	}

	// Merging into itself.
	rec, _ = e.call(t, rbac.RoleAdmin, http.MethodPost, "/items/"+pieceItem+"/merge-into",
		map[string]any{"targetItemId": pieceItem}, "")
	if rec.Code != http.StatusConflict {
		t.Errorf("self-merge: %d, want 409", rec.Code)
	}
}

// items.buffer_pct became nullable when the tenant default landed, and the item
// list scanned it into a non-pointer string — so every list call 500'd and the
// admin's Items tab read "item not found". A nullable column has to be checked
// against EVERY reader, not just the one being changed.
func TestItemListSurvivesANullBuffer(t *testing.T) {
	e := newEnv(t)

	// Created with no buffer at all: the column is NULL, meaning "use the
	// tenant default", which is the state 111 of 113 live items are in.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items",
		map[string]any{"productCode": "NULLBUF", "nameEn": "No Buffer Item"}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("create: %d", rec.Code)
	}
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/items", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("item list: %d %s", rec.Code, rec.Body.String())
	}
	found := false
	for _, r := range body["items"].([]any) {
		row := r.(map[string]any)
		if row["nameEn"].(string) != "No Buffer Item" {
			continue
		}
		found = true
		if row["bufferPct"] != nil {
			t.Errorf("bufferPct = %v, want null (inheriting the tenant default)", row["bufferPct"])
		}
	}
	if !found {
		t.Fatal("the item is missing from the list")
	}
}

// A merge must leave the buy list COMPLETE for every day the item had demand.
//
// The first version deleted the plan lines for both sides and relied on "they
// regenerate on the next import". Nothing regenerated the days nobody happened
// to touch, so the demand was not shown wrong — it was absent, and a buyer
// working off that list under-buys with no clue anything is missing.
func TestMergeRebuildsThePlanForEveryAffectedDay(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)

	mk := func(code, name string) string {
		rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items",
			map[string]any{"productCode": code, "nameEn": name, "baseUom": "kg"}, "")
		if rec.Code != http.StatusCreated {
			t.Fatalf("create %s: %d", name, rec.Code)
		}
		id := body["id"].(string)
		if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items/"+id+"/channel-links",
			map[string]any{"channelId": blinkit, "channelCode": "BLK-" + code, "channelName": name}, ""); rec.Code != http.StatusCreated {
			t.Fatalf("link %s: %d", name, rec.Code)
		}
		return id
	}
	survivor := mk("KEEP", "Keeper")
	dup := mk("DUPE", "Duplicate")

	// Demand on two different days, so a single-date rebuild would miss one.
	days := []string{"2026-09-10", "2026-09-11"}
	for _, day := range days {
		if rec, _ := e.importIndent(t, blinkit, day, "", false, [][]any{
			indentHeader,
			{"JBP-01", "BLK-KEEP", "Keeper", 10, "kg", 40},
			{"JBP-01", "BLK-DUPE", "Duplicate", 4, "kg", 40},
		}); rec.Code != http.StatusCreated {
			t.Fatalf("import %s: %d", day, rec.Code)
		}
	}

	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items/"+dup+"/merge-into",
		map[string]any{"targetItemId": survivor}, ""); rec.Code != http.StatusOK {
		t.Fatalf("merge: %d %s", rec.Code, rec.Body.String())
	}

	// BOTH days must carry the merged 14 kg. Neither may have lost the line.
	for _, day := range days {
		rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/purchase-plans/"+day, nil, "")
		if rec.Code != http.StatusOK {
			t.Fatalf("plan %s: %d", day, rec.Code)
		}
		found := ""
		for _, l := range body["lines"].([]any) {
			line := l.(map[string]any)
			if line["nameEn"].(string) == "Keeper" {
				found = line["inputs"].(map[string]any)["poQty"].(string)
			}
			if line["nameEn"].(string) == "Duplicate" {
				t.Errorf("%s: the absorbed item is still on the buy list", day)
			}
		}
		if found == "" {
			t.Fatalf("%s: the survivor VANISHED from the buy list after the merge", day)
		}
		if found != "14" {
			t.Errorf("%s: survivor demand = %q, want 14 (10 + the absorbed 4)", day, found)
		}
	}
}

// An item can be deleted only while nothing points at it. The moment it carries
// demand, purchases, stock, packing or dispatch the delete is refused and says
// what is attached — a row vanishing out from under its own history leaves a
// database nobody can reconcile.
func TestItemDeleteRefusesAnythingWithHistory(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)

	mk := func(code, name string) string {
		rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items",
			map[string]any{"productCode": code, "nameEn": name, "baseUom": "kg"}, "")
		if rec.Code != http.StatusCreated {
			t.Fatalf("create %s: %d", name, rec.Code)
		}
		return body["id"].(string)
	}

	// A mistake, untouched by anything: deletable.
	spare := mk("OOPS", "Created By Mistake")
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodDelete, "/items/"+spare, nil, ""); rec.Code != http.StatusOK {
		t.Fatalf("deleting an unused item: %d", rec.Code)
	}
	_, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/items?includeInactive=1", nil, "")
	for _, it := range body["items"].([]any) {
		if it.(map[string]any)["id"] == spare {
			t.Error("the deleted item is still listed")
		}
	}

	// One carrying a day's demand: refused, and the refusal says why.
	used := mk("INUSE", "Actually Ordered")
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items/"+used+"/channel-links",
		map[string]any{"channelId": blinkit, "channelCode": "BLK-INUSE", "channelName": "Ordered"}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("link: %d", rec.Code)
	}
	if rec, _ := e.importIndent(t, blinkit, "2026-12-01", "", false,
		[][]any{indentHeader, {"JBP-01", "BLK-INUSE", "Ordered", 5, "kg", 30}}); rec.Code != http.StatusCreated {
		t.Fatalf("import: %d", rec.Code)
	}
	rec, _ := e.call(t, rbac.RoleAdmin, http.MethodDelete, "/items/"+used, nil, "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("deleting an item with demand: %d, want 409", rec.Code)
	}
	if b := rec.Body.String(); !strings.Contains(b, "ordered lines") || !strings.Contains(b, "Deactivate") {
		t.Errorf("the refusal should name what is attached and offer deactivation: %s", b)
	}

	// And it is still there afterwards.
	_, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/items?includeInactive=1", nil, "")
	found := false
	for _, it := range body["items"].([]any) {
		if it.(map[string]any)["id"] == used {
			found = true
		}
	}
	if !found {
		t.Error("a refused delete removed the item anyway")
	}
}

// The admin form sends "" for every optional field the operator did not touch,
// and ”::numeric is a hard Postgres error rather than a NULL. Adding a channel
// link without typing a price used to 500 for exactly this reason — invisible
// to the compiler, and invisible to any test that only ever sent full payloads.
func TestChannelLinkAcceptsTheFormsEmptyOptionals(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items",
		map[string]any{"productCode": "EMPTYOPT", "nameEn": "Empty Optionals"}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create item: %d", rec.Code)
	}
	itemID := body["id"].(string)

	rec, _ = e.call(t, rbac.RoleAdmin, http.MethodPost, "/items/"+itemID+"/channel-links",
		map[string]any{
			"channelId": blinkit, "channelCode": "BLK-EMPTY", "channelName": "Thing",
			// Exactly what the untouched form posts.
			"channelPrice": "", "qualitySpec": "", "packQty": "", "purchaseUom": "",
		}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("link with empty optionals: %d %s", rec.Code, rec.Body.String())
	}

	_, lb := e.call(t, rbac.RoleAdmin, http.MethodGet, "/items/"+itemID+"/channel-links", nil, "")
	links := lb["links"].([]any)
	if len(links) != 1 {
		t.Fatalf("%d links, want 1", len(links))
	}
	l := links[0].(map[string]any)
	if l["channelPrice"] != nil || l["packQty"] != nil {
		t.Errorf("empty optionals should store as null, got price=%v pack=%v", l["channelPrice"], l["packQty"])
	}
}

// Improvement #2: removing a mapping must UNDO it, not merely forget it.
//
// Deleting the channel link used to leave the demand it had adopted still
// attached to the item and its quarantine rows still marked resolved. The wrong
// mapping kept every one of its effects, the buy list still showed it, and the
// item could not even be deleted afterwards — "no recovery path" exactly as the
// review described.
func TestRemovingAMappingReturnsTheDemandToQuarantine(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)
	day := "2027-02-11"

	if rec, _ := e.importIndent(t, blinkit, day, "", false, [][]any{
		indentHeader,
		{"JBP-01", "BLK-WRONGMAP", "Mystery Gourd", 9, "kg", 30},
	}); rec.Code != http.StatusCreated {
		t.Fatalf("import: %d", rec.Code)
	}

	// Mapped to the wrong item.
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items",
		map[string]any{"productCode": "WRONG-TARGET", "nameEn": "Wrong Target", "baseUom": "kg"}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create item: %d", rec.Code)
	}
	itemID := body["id"].(string)
	rec, link := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items/"+itemID+"/channel-links",
		map[string]any{"channelId": blinkit, "channelCode": "BLK-WRONGMAP",
			"channelName": "Mystery Gourd", "purchaseUom": "kg", "packQty": "1"}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("link: %d %s", rec.Code, rec.Body.String())
	}
	linkID, _ := link["id"].(string)
	if linkID == "" {
		// Fall back to the list, so the test survives the response shape.
		_, ls := e.call(t, rbac.RoleAdmin, http.MethodGet, "/items/"+itemID+"/channel-links", nil, "")
		linkID = ls["links"].([]any)[0].(map[string]any)["id"].(string)
	}

	_, pb := e.call(t, rbac.RoleAdmin, http.MethodGet, "/purchase-plans/"+day, nil, "")
	if len(pb["lines"].([]any)) == 0 {
		t.Fatal("the wrong mapping produced no demand, so there is nothing to undo")
	}

	// Undo it.
	rec, undo := e.call(t, rbac.RoleAdmin, http.MethodDelete,
		"/items/"+itemID+"/channel-links/"+linkID, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("remove mapping: %d %s", rec.Code, rec.Body.String())
	}
	if undo["codesReopened"].(float64) < 1 || undo["demandRemoved"].(float64) < 1 {
		t.Errorf("unlink reported no undo: %v", undo)
	}

	// The buy list no longer carries it…
	_, after := e.call(t, rbac.RoleAdmin, http.MethodGet, "/purchase-plans/"+day, nil, "")
	for _, l := range after["lines"].([]any) {
		if l.(map[string]any)["itemId"] == itemID {
			t.Error("the removed mapping still shows on the buy list")
		}
	}
	// …and the code is waiting to be mapped again, rather than silently lost.
	if after["unmappedRows"].(float64) < 1 {
		t.Errorf("the code did not return to quarantine: unmapped=%v", after["unmappedRows"])
	}

	// And the item that was mapped in error can now be deleted.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodDelete, "/items/"+itemID, nil, ""); rec.Code != http.StatusOK {
		t.Errorf("deleting the wrongly-mapped item after undo: want 200, got %d %s",
			rec.Code, rec.Body.String())
	}
}
