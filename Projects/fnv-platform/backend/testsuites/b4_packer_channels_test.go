package testsuites

// Channel-based packer assignment.
//
// Packing work was dealt out purely by weight over everybody on shift; channel
// was carried on the line only so the label could print. The client's team does
// not work that way — a packer handles Blinkit, or Flipkart — and the only way
// to arrange that was to hand-build a work order picking a channel and a store
// on every line.
//
// The assertion that matters most here is the negative one. A rota that packs
// what it can and quietly leaves one marketplace's orders unassigned is worse
// than one that refuses, because a successful-looking response is the last
// thing anybody checks. TestGenerateRefusesWhenAChannelHasNoPacker is the test
// that would catch that regression; the rest keep it from over-correcting.

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// setRota assigns the channels a packer works.
func (e *env) setRota(t *testing.T, userID string, channelIDs []string) {
	t.Helper()
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPut, "/packing/rota/"+userID,
		map[string]any{"channelIds": channelIDs}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("set rota for %s: %d %v", userID, rec.Code, body)
	}
}

// packerIDs returns the ids of everyone the rota screen counts as a packer.
func (e *env) packerIDs(t *testing.T) []string {
	t.Helper()
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/packing/rota", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("rota list: %d %s", rec.Code, rec.Body.String())
	}
	var out []string
	for _, p := range body["packers"].([]any) {
		out = append(out, p.(map[string]any)["userId"].(string))
	}
	return out
}

// TestGenerateProducesUnboundPool: generation no longer assigns packers. It
// lays the day's work out as an unbound pool — one work order per store, with no
// packer — for a supervisor to hand out. (The channel rota screen still exists,
// but it no longer steers generation.)
func TestGenerateProducesUnboundPool(t *testing.T) {
	e := newEnv(t)
	appleID, _, blinkit := e.seedCatalog(t)
	flipkart := e.channelID(t, "FLIPKART")
	day := "2027-03-01"
	e.seedPackableDay(t, day, appleID, blinkit, flipkart)

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/packing/generate?date="+day, map[string]any{}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("generate: %d %s", rec.Code, rec.Body.String())
	}
	if created, _ := body["created"].(float64); created <= 0 {
		t.Fatalf("nothing pooled: %v", body)
	}
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/work-orders?date="+day, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("work orders: %d", rec.Code)
	}
	wos, _ := body["workOrders"].([]any)
	if len(wos) == 0 {
		t.Fatal("no work orders created")
	}
	for _, w := range wos {
		if wo := w.(map[string]any); wo["assignedUserId"] != nil {
			t.Errorf("a freshly generated order is already bound to %v — generation must not assign", wo["assignedUserId"])
		}
	}
}

// TestSupervisorAssignsAndOrderCannotBeSplit is the heart of the new flow: a
// supervisor hands pooled items to a packer, and once an order is bound to one
// packer its items can never go to a second — items are the grain you select,
// the work order is the grain that cannot be split.
func TestSupervisorAssignsAndOrderCannotBeSplit(t *testing.T) {
	e := newEnv(t)
	appleID, _, blinkit := e.seedCatalog(t)
	flipkart := e.channelID(t, "FLIPKART")
	day := "2027-04-01"
	e.seedPackableDay(t, day, appleID, blinkit, flipkart)
	roles := e.roleIDsByName(t)
	packerA, tokA := e.makeUser(t, "Assign Packer A", roles["Packer"], nil)
	packerB, tokB := e.makeUser(t, "Assign Packer B", roles["Packer"], nil)

	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/packing/generate?date="+day, map[string]any{}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("generate: %d", rec.Code)
	}
	lines := e.assignableLines(t, day)
	if len(lines) == 0 {
		t.Fatal("no pooled lines to assign")
	}
	line1 := lines[0]["lineId"].(string)

	// Hand it to A.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/packing/assign",
		map[string]any{"packerId": packerA, "lineIds": []string{line1}}, ""); rec.Code != http.StatusOK {
		t.Fatalf("assign to A: %d", rec.Code)
	}
	// The same line — its order now bound to A — cannot go to B.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/packing/assign",
		map[string]any{"packerId": packerB, "lineIds": []string{line1}}, ""); rec.Code != http.StatusConflict {
		t.Fatalf("assigning A's order to B must conflict, got %d", rec.Code)
	}
	// A sees the line on their own screen; B sees nothing.
	if n := e.ownLineCount(t, tokA, day); n == 0 {
		t.Error("packer A cannot see the line assigned to them")
	}
	if n := e.ownLineCount(t, tokB, day); n != 0 {
		t.Errorf("packer B sees %d lines they were never assigned", n)
	}
}

// TestSupervisorSeesOnlyTheirCategories: a supervisor's assign feed is scoped to
// the categories they hold, and nothing else.
func TestSupervisorSeesOnlyTheirCategories(t *testing.T) {
	e := newEnv(t)
	appleID, _, blinkit := e.seedCatalog(t)
	flipkart := e.channelID(t, "FLIPKART")
	day := "2027-04-03"
	e.seedPackableDay(t, day, appleID, blinkit, flipkart)
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/packing/generate?date="+day, map[string]any{}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("generate: %d", rec.Code)
	}
	pool := e.assignableLines(t, day)
	if len(pool) == 0 {
		t.Fatal("no pooled lines")
	}
	appleCat := pool[0]["category"].(string)

	roles := e.roleIDsByName(t)
	supID, supTok := e.makeUser(t, "Cat Supervisor", roles["Supervisor"], nil)

	// Scoped to a category the pool does not contain: the feed is empty.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPut, "/packing/supervisor-categories/"+supID,
		map[string]any{"categories": []string{"NoSuchCategory"}}, ""); rec.Code != http.StatusOK {
		t.Fatalf("set categories: %d", rec.Code)
	}
	if lines := e.assignableLinesAs(t, supTok, day); len(lines) != 0 {
		t.Errorf("supervisor scoped to NoSuchCategory still sees %d lines", len(lines))
	}
	// Scoped to the item's real category: they see the pool.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPut, "/packing/supervisor-categories/"+supID,
		map[string]any{"categories": []string{appleCat}}, ""); rec.Code != http.StatusOK {
		t.Fatalf("set real category: %d", rec.Code)
	}
	if lines := e.assignableLinesAs(t, supTok, day); len(lines) == 0 {
		t.Error("supervisor scoped to the item's own category sees nothing")
	}
}

// TestBoardShowsUnassignedItems: pooled work nobody has been handed shows up on
// the admin board, flagged as having no supervisor when no category is owned.
func TestBoardShowsUnassignedItems(t *testing.T) {
	e := newEnv(t)
	appleID, _, blinkit := e.seedCatalog(t)
	flipkart := e.channelID(t, "FLIPKART")
	day := "2027-04-02"
	e.seedPackableDay(t, day, appleID, blinkit, flipkart)
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/packing/generate?date="+day, map[string]any{}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("generate: %d", rec.Code)
	}
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/packing/board?date="+day, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("board: %d %s", rec.Code, rec.Body.String())
	}
	un, _ := body["unassigned"].([]any)
	if len(un) == 0 {
		t.Fatal("freshly generated pool should show as unassigned on the board")
	}
	for _, o := range un {
		if o.(map[string]any)["hasSupervisor"].(bool) {
			t.Error("no supervisor categories were set, yet an item claims a supervisor")
		}
	}
}

// assignableLines fetches the admin's view of the pool (admin holds no
// categories, so it sees everything).
func (e *env) assignableLines(t *testing.T, day string) []map[string]any {
	t.Helper()
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/packing/assignable?date="+day, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("assignable: %d %s", rec.Code, rec.Body.String())
	}
	var out []map[string]any
	for _, l := range body["lines"].([]any) {
		out = append(out, l.(map[string]any))
	}
	return out
}

// assignableLinesAs fetches the assign feed as a specific token holder.
func (e *env) assignableLinesAs(t *testing.T, token, day string) []map[string]any {
	t.Helper()
	rec := e.callWithToken(t, token, http.MethodGet, "/packing/assignable?date="+day, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("assignable as token: %d %s", rec.Code, rec.Body.String())
	}
	var parsed map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &parsed)
	var out []map[string]any
	for _, l := range parsed["lines"].([]any) {
		out = append(out, l.(map[string]any))
	}
	return out
}

// ownLineCount counts the work-order lines a packer sees on their own screen.
func (e *env) ownLineCount(t *testing.T, token, day string) int {
	t.Helper()
	rec := e.callWithToken(t, token, http.MethodGet, "/work-orders?date="+day, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("own work orders: %d %s", rec.Code, rec.Body.String())
	}
	var parsed map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &parsed)
	n := 0
	for _, w := range parsed["workOrders"].([]any) {
		n += len(w.(map[string]any)["lines"].([]any))
	}
	return n
}

// TestUnconfiguredRotaBehavesAsBefore. Shipping a rota that refuses to generate
// until somebody fills in a screen they have never seen would stop the morning
// dead, so an estate with no assignments keeps the old behaviour exactly.
func TestUnconfiguredRotaBehavesAsBefore(t *testing.T) {
	e := newEnv(t)
	appleID, _, blinkit := e.seedCatalog(t)
	flipkart := e.channelID(t, "FLIPKART")
	day := "2027-03-03"
	e.seedPackableDay(t, day, appleID, blinkit, flipkart)

	// No setRota calls at all.
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/packing/generate?date="+day, map[string]any{}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("an unconfigured rota must generate as it always did, got %d %s",
			rec.Code, rec.Body.String())
	}
	if created, _ := body["created"].(float64); created <= 0 {
		t.Fatalf("nothing was assigned: %v", body)
	}
}

// TestRotaRefusesANonPacker — recording a channel against a driver would show a
// coverage on screen that generation does not honour.
func TestRotaRefusesANonPacker(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)
	roles := e.roleIDsByName(t)
	driverID, _ := e.makeUser(t, "Rota Driver", roles["Driver"], nil)

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPut, "/packing/rota/"+driverID,
		map[string]any{"channelIds": []string{blinkit}}, "")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("assigning channels to a non-packer must be refused, got %d %s",
			rec.Code, rec.Body.String())
	}
	if msg, _ := body["error"].(string); !strings.Contains(msg, "packer role") {
		t.Errorf("the refusal should say why, got %q", msg)
	}
}

// TestSecondaryRolePackerReceivesWork. planWorkers used to join roles on
// users.role_id alone, so somebody whose PRIMARY role is Driver and whose
// second role is Packer never received generated work — defeating the whole
// point of multi-role (migration 0031, "packs in the morning, drives in the
// afternoon").
func TestSecondaryRolePackerReceivesWork(t *testing.T) {
	e := newEnv(t)
	roles := e.roleIDsByName(t)
	userID, _ := e.makeUser(t, "Driver Who Packs", roles["Driver"], []string{roles["Packer"]})

	for _, id := range e.packerIDs(t) {
		if id == userID {
			return // listed as a packer, which is what generation now uses
		}
	}
	t.Fatal("a user whose SECOND role is Packer is not counted as a packer — they would never be dealt work")
}

// seedPackableDay puts demand from BOTH channels on the date and grades enough
// stock to cover it, so generation has real work to deal out.
func (e *env) seedPackableDay(t *testing.T, day, itemID, blinkit, flipkart string) {
	t.Helper()
	// Each channel needs its own store: a store belongs to exactly one channel,
	// and it is the store that tells a work-order line which channel it is for.
	// Blinkit's apple code is mapped by seedCatalog; Flipkart's is not.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items/"+itemID+"/channel-links",
		map[string]any{"channelId": flipkart, "channelCode": "FLP-APL"}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("flipkart apple link: %d %s", rec.Code, rec.Body.String())
	}
	for _, ch := range []struct{ id, store, code string }{
		{blinkit, "JBP-B1", "BLK-APL"},
		{flipkart, "JBP-F1", "FLP-APL"},
	} {
		e.call(t, rbac.RoleAdmin, http.MethodPost, "/channels/"+ch.id+"/stores",
			map[string]any{"storeCode": ch.store, "name": "Rota Store " + ch.store}, "")
		rows := [][]any{indentHeader, {ch.store, ch.code, "Apple Royal Gala", 10, "kg", 30}}
		if rec, _ := e.importIndent(t, ch.id, day, "", false, rows); rec.Code != http.StatusCreated {
			t.Fatalf("import for channel %s: %d", ch.id, rec.Code)
		}
	}
	_, vBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Rota Mandi " + day, "type": "mandi", "phone": "9555590001"}, "")
	e.gradedStock(t, itemID, vBody["id"].(string), day, "200")
}

func channelNamesOf(m map[string]bool) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return out
}
