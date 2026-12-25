package testsuites

// Checking returned goods back in at the gate.
//
// /rtv-lines/{id}/reinspect has existed and been tested since B13, and nothing
// ever called it: no screen, and no role holding RTV:Write outside the office.
// So when a van came back with stock a store had rejected, the quantity was
// recorded as returned and then believed. Whether those crates were still
// saleable or were compost was a question the system never asked, and the
// difference is the whole value of the goods.
//
// Two things had to be true for the endpoint to become reachable: somebody at
// the gate must hold the permission, and there must be a list answering "what
// came back today" — the old list is per DISPATCH, which is useless to a person
// standing at a gate watching two vans reverse in.

import (
	"net/http"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// TestGatekeeperCanCheckReturnsIn is the headline: the role that stands at the
// gate can now do the job that happens at the gate.
func TestGatekeeperCanCheckReturnsIn(t *testing.T) {
	e := newEnv(t)
	day := "2027-07-01"
	lineID := e.returnedLine(t, day)

	// The list they actually open: today's returns, no dispatch id needed.
	rec, body := e.call(t, rbac.RoleGatekeeper, http.MethodGet, "/rtv-lines/awaiting?date="+day, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("a gatekeeper cannot see the day's returns: %d %s", rec.Code, rec.Body.String())
	}
	if n, _ := body["pending"].(float64); n < 1 {
		t.Fatalf("pending = %v, want at least the line just returned", body["pending"])
	}
	lines := body["lines"].([]any)
	first := lines[0].(map[string]any)
	// The screen needs enough to identify the crate without a second call.
	for _, k := range []string{"nameEn", "storeCode", "qty", "uom", "reasonCode", "driverName", "reinspected"} {
		if _, ok := first[k]; !ok {
			t.Errorf("returned line is missing %s: %v", k, first)
		}
	}

	// And they can record what they found. Waste needs video evidence, which is
	// the existing FR-RTV-07 rule and applies to them like anyone else.
	if rec, _ := e.call(t, rbac.RoleGatekeeper, http.MethodPost, "/rtv-lines/"+lineID+"/reinspect",
		map[string]any{"goodQty": "6", "wasteQty": "4"}, ""); rec.Code != http.StatusBadRequest {
		t.Fatalf("waste recorded without a video: %d", rec.Code)
	}
	videoID := e.uploadMedia(t, rbac.RoleGatekeeper, "wastage_video", []byte("returned-goods"))
	if rec, _ := e.call(t, rbac.RoleGatekeeper, http.MethodPost, "/rtv-lines/"+lineID+"/reinspect",
		map[string]any{"goodQty": "6", "wasteQty": "4", "videoMediaId": videoID}, ""); rec.Code != http.StatusOK {
		t.Fatalf("a gatekeeper cannot record a re-inspection: %d %s", rec.Code, rec.Body.String())
	}

	// Once checked it stops being work, and what was found is readable.
	_, after := e.call(t, rbac.RoleGatekeeper, http.MethodGet, "/rtv-lines/awaiting?date="+day, nil, "")
	for _, raw := range after["lines"].([]any) {
		l := raw.(map[string]any)
		if l["id"] != lineID {
			continue
		}
		if l["reinspected"] != true {
			t.Error("the line is still listed as unchecked after re-inspection")
		}
		if l["goodQty"] != "6" || l["wasteQty"] != "4" {
			t.Errorf("what was found is not reported back: good=%v waste=%v", l["goodQty"], l["wasteQty"])
		}
	}
}

// TestUncheckedReturnsComeFirst — the list is a worklist, so the work is at the
// top. A finished line sinking below the pending ones is the difference between
// a queue and a report.
func TestUncheckedReturnsComeFirst(t *testing.T) {
	e := newEnv(t)
	day := "2027-07-02"
	// Two returns off ONE trip: the catalogue can only be seeded once, and two
	// crates coming back from the same van is the ordinary case anyway.
	first, second := e.twoReturnedLines(t, day)

	// All of it good, so no video is needed — good + waste must account for the
	// whole returned quantity, so read what actually came back rather than
	// assuming a number.
	_, queue := e.call(t, rbac.RoleGatekeeper, http.MethodGet, "/rtv-lines/awaiting?date="+day, nil, "")
	qty := ""
	for _, raw := range queue["lines"].([]any) {
		if m := raw.(map[string]any); m["id"] == first {
			qty, _ = m["qty"].(string)
		}
	}
	if qty == "" {
		t.Fatal("the line to be checked is not in the queue")
	}
	if rec, _ := e.call(t, rbac.RoleGatekeeper, http.MethodPost, "/rtv-lines/"+first+"/reinspect",
		map[string]any{"goodQty": qty, "wasteQty": "0"}, ""); rec.Code != http.StatusOK {
		t.Fatalf("reinspect %s good: %d", qty, rec.Code)
	}
	_, body := e.call(t, rbac.RoleGatekeeper, http.MethodGet, "/rtv-lines/awaiting?date="+day, nil, "")
	lines := body["lines"].([]any)
	if len(lines) < 2 {
		t.Fatalf("want both returned lines, got %d", len(lines))
	}
	if lines[0].(map[string]any)["id"] != second {
		t.Errorf("the unchecked line is not first: %v", lines[0].(map[string]any)["id"])
	}
	if n, _ := body["pending"].(float64); n != 1 {
		t.Errorf("pending = %v, want 1", body["pending"])
	}
}

// TestPackerCannotCheckReturnsIn — RTV is not everybody's.
func TestPackerCannotCheckReturnsIn(t *testing.T) {
	e := newEnv(t)
	day := "2027-07-03"
	lineID := e.returnedLine(t, day)
	if rec, _ := e.call(t, rbac.RolePacker, http.MethodGet, "/rtv-lines/awaiting?date="+day, nil, ""); rec.Code != http.StatusForbidden {
		t.Errorf("a packer read the returns queue: %d", rec.Code)
	}
	if rec, _ := e.call(t, rbac.RolePacker, http.MethodPost, "/rtv-lines/"+lineID+"/reinspect",
		map[string]any{"goodQty": "1", "wasteQty": "0"}, ""); rec.Code != http.StatusForbidden {
		t.Errorf("a packer recorded a re-inspection: %d", rec.Code)
	}
}

// returnedLine sends a trip, has the driver record a damage return against it,
// and hands back the rtv line that is now sitting at the gate unchecked.
func (e *env) returnedLine(t *testing.T, day string) string {
	t.Helper()
	dispatchID, tripLineID, storeID, _ := e.confirmedDispatch(t, day)
	if rec, _ := e.call(t, rbac.RoleDriver, http.MethodPost, "/dispatches/"+dispatchID+"/rtv-notes",
		map[string]any{
			"storeId": storeID,
			"lines":   []map[string]any{{"dispatchLineId": tripLineID, "qty": "10", "reasonCode": "crushed"}},
		}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("damage note: %d %s", rec.Code, rec.Body.String())
	}
	_, body := e.call(t, rbac.RoleSupervisor, http.MethodGet, "/dispatches/"+dispatchID+"/rtv", nil, "")
	for _, l := range body["lines"].([]any) {
		m := l.(map[string]any)
		if m["reinspected"] != true {
			return m["id"].(string)
		}
	}
	t.Fatal("no unchecked rtv line after the damage note")
	return ""
}

// twoReturnedLines puts two separate damage returns on one trip, so the queue
// has something to order.
func (e *env) twoReturnedLines(t *testing.T, day string) (string, string) {
	t.Helper()
	dispatchID, tripLineID, storeID, _ := e.confirmedDispatch(t, day)
	for _, qty := range []string{"5", "6"} {
		if rec, _ := e.call(t, rbac.RoleDriver, http.MethodPost, "/dispatches/"+dispatchID+"/rtv-notes",
			map[string]any{
				"storeId": storeID,
				"lines":   []map[string]any{{"dispatchLineId": tripLineID, "qty": qty, "reasonCode": "crushed"}},
			}, ""); rec.Code != http.StatusCreated {
			t.Fatalf("damage note %s: %d %s", qty, rec.Code, rec.Body.String())
		}
	}
	_, body := e.call(t, rbac.RoleSupervisor, http.MethodGet, "/dispatches/"+dispatchID+"/rtv", nil, "")
	ids := []string{}
	for _, l := range body["lines"].([]any) {
		ids = append(ids, l.(map[string]any)["id"].(string))
	}
	if len(ids) < 2 {
		t.Fatalf("want two returned lines, got %d", len(ids))
	}
	return ids[0], ids[1]
}
