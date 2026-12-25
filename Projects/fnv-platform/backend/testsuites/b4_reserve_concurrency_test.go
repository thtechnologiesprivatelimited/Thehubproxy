package testsuites

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/platform/idem"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// rawCall issues a request without any *testing.T interaction, so it is safe to
// run from a goroutine (e.call uses t.Fatal, which a non-test goroutine must
// not touch). Returns the status code only.
func (e *env) rawCall(role, method, path string, body any) int {
	var reader *bytes.Reader
	if body != nil {
		raw, _ := json.Marshal(body)
		reader = bytes.NewReader(raw)
	} else {
		reader = bytes.NewReader(nil)
	}
	req := httptest.NewRequest(method, "/api/v1"+path, reader)
	req.Header.Set("Authorization", "Bearer "+e.tokens[role])
	if method != http.MethodGet {
		req.Header.Set(idem.Header, uuid.NewString())
	}
	rec := httptest.NewRecorder()
	e.handler.ServeHTTP(rec, req)
	return rec.Code
}

// ADR 0005's subtle case: two confirms of the same item racing against packed
// stock that fits only one. The FOR UPDATE lock on the item's P account row
// must serialize them so exactly one wins — a check that read the balance
// without the lock would let both pass and over-commit the pool.
func TestSegregationConfirmSerializesUnderContention(t *testing.T) {
	e := newEnv(t)
	appleID, _, blinkit := e.seedCatalog(t)
	day := "2026-12-02"

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Race Vendor", "type": "mandi", "phone": "9555550099"}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("vendor create: %d", rec.Code)
	}
	vendorID := body["id"].(string)

	mkStore := func(code string) string {
		rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/channels/"+blinkit+"/stores",
			map[string]any{"storeCode": code, "name": code}, "")
		if rec.Code != http.StatusCreated {
			t.Fatalf("store %s: %d", code, rec.Code)
		}
		return body["id"].(string)
	}
	storeA, storeB := mkStore("JBP-90"), mkStore("JBP-91")

	e.gradedStock(t, appleID, vendorID, day, "100")
	packerID := e.userID(t, rbac.RolePacker)

	// Pack 10 to each store → P pool = 20, two lines each packed 10.
	for _, store := range []string{storeA, storeB} {
		wrec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/work-orders", map[string]any{
			"fulfilmentDate": day, "assignedUserId": packerID,
			"lines": []map[string]any{
				{"itemId": appleID, "grade": "A", "targetQty": "10", "packCount": 1, "channelId": blinkit, "storeId": store},
			},
		}, "")
		if wrec.Code != http.StatusCreated {
			t.Fatal("work order failed")
		}
	}
	rec, body = e.call(t, rbac.RolePacker, http.MethodGet, "/work-orders?date="+day, nil, "")
	for _, wo := range body["workOrders"].([]any) {
		for _, l := range wo.(map[string]any)["lines"].([]any) {
			lm := l.(map[string]any)
			if rec, _ := e.call(t, rbac.RolePacker, http.MethodPost, "/work-order-lines/"+lm["id"].(string)+"/packing",
				map[string]any{"inputQty": "10", "goodQty": "10"}, ""); rec.Code != http.StatusCreated {
				t.Fatalf("pack line: %d", rec.Code)
			}
		}
	}

	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodGet, "/segregation?date="+day, nil, "")
	segA := segLineFor(t, body, storeA)
	segB := segLineFor(t, body, storeB)

	// Both confirm 15 at once. Demand 30 > P 20; 20 free. Exactly one 15 fits
	// (5 left), the other must 409. Without the row lock both could read "20
	// free" and both post, over-committing to 30.
	var wg sync.WaitGroup
	codes := make([]int, 2)
	wg.Add(2)
	go func() {
		defer wg.Done()
		codes[0] = e.rawCall(rbac.RoleSupervisor, http.MethodPatch, "/segregation/lines/"+segA, map[string]any{"confirmedQty": "15"})
	}()
	go func() {
		defer wg.Done()
		codes[1] = e.rawCall(rbac.RoleSupervisor, http.MethodPatch, "/segregation/lines/"+segB, map[string]any{"confirmedQty": "15"})
	}()
	wg.Wait()

	ok, conflict := 0, 0
	for _, c := range codes {
		switch c {
		case http.StatusOK:
			ok++
		case http.StatusConflict:
			conflict++
		default:
			t.Fatalf("unexpected status %d in race", c)
		}
	}
	if ok != 1 || conflict != 1 {
		t.Fatalf("want exactly one 200 and one 409, got %v", codes)
	}
}
