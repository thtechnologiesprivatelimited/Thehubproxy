package testsuites

import (
	"bytes"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/platform/idem"
	"github.com/netsphere/fnv-platform/backend/internal/platform/ledger"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// TestStockAdjustmentGuards covers the manual stock adjustment (FR-STK-06,
// TC-STK-04): a Supervisor is blocked (STK=Write, the route needs Full), an
// Admin without a reason is rejected, and an Admin with a reason posts a
// compensating stock_item delta that is audited on the item and reconciles from
// raw ledger entries. An adjustment that would drive stock below zero is
// refused, leaving the balance untouched.
func TestStockAdjustmentGuards(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)
	stockKey := appleID + "/A"

	// 1) Supervisor is blocked (STK=Write; the adjustment route needs Full).
	rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/stock/adjustments",
		map[string]any{"itemId": appleID, "grade": "A", "delta": "100", "reason": "opening stock"}, "")
	if rec.Code != http.StatusForbidden {
		t.Fatalf("supervisor adjustment: %d, want 403", rec.Code)
	}

	// 2) Admin without a reason is rejected (reason is mandatory).
	rec, _ = e.call(t, rbac.RoleAdmin, http.MethodPost, "/stock/adjustments",
		map[string]any{"itemId": appleID, "grade": "A", "delta": "100", "reason": "   "}, "")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("admin adjustment without reason: %d, want 400", rec.Code)
	}

	// 3) Admin with a reason succeeds: apple/A 0 → 100.
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/stock/adjustments",
		map[string]any{"itemId": appleID, "grade": "A", "delta": "100", "reason": "found in cold room"}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("admin adjustment: %d %s", rec.Code, rec.Body.String())
	}
	if body["systemQty"] != "0" || body["delta"] != "100" || body["newQty"] != "100" {
		t.Fatalf("adjustment response = %v", body)
	}
	e.ledgerCheck(t, ledger.StockItem, stockKey, "100")
	if n := e.auditCount(t, "stock.adjusted", appleID); n != 1 {
		t.Fatalf("stock.adjusted audit rows = %d, want 1", n)
	}

	// A downward adjustment reduces stock; a further overdraw is refused (409)
	// and leaves the balance where it was.
	rec, _ = e.call(t, rbac.RoleAdmin, http.MethodPost, "/stock/adjustments",
		map[string]any{"itemId": appleID, "grade": "A", "delta": "-40", "reason": "spoilage"}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("downward adjustment: %d %s", rec.Code, rec.Body.String())
	}
	e.ledgerCheck(t, ledger.StockItem, stockKey, "60")

	rec, _ = e.call(t, rbac.RoleAdmin, http.MethodPost, "/stock/adjustments",
		map[string]any{"itemId": appleID, "grade": "A", "delta": "-1000", "reason": "typo"}, "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("overdraw adjustment: %d, want 409", rec.Code)
	}
	e.ledgerCheck(t, ledger.StockItem, stockKey, "60") // unchanged after the rejected overdraw

	e.assertNoDrift(t)
}

// TestStockCountVarianceAndFreshness covers the physical stock count (FR-STK-12,
// TC-STK-11): a Supervisor may run the count (STK=Write), a reason is mandatory,
// and the variance (counted − system) posts as a compensating stock_item delta
// so on-hand stock reads the counted value everywhere. The variance is valued
// in the M15 count-variance report, and the next purchase list flags items not
// physically counted within the configured window.
func TestStockCountVarianceAndFreshness(t *testing.T) {
	e := newEnv(t)
	appleID, beansID, blinkit := e.seedCatalog(t)
	day := "2026-08-11"
	stockKey := appleID + "/A"

	// System stock: 100 kg apple, ungraded, at rate 30 (confirmed stock-in).
	e.buyAndConfirm(t, appleID, day, "100", "30", 0)
	e.ledgerCheck(t, ledger.StockItem, stockKey, "100")

	// 1) Supervisor count without a reason is rejected.
	rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/stock/counts",
		map[string]any{"itemId": appleID, "grade": "A", "countedQty": "92", "reason": ""}, "")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("count without reason: %d, want 400", rec.Code)
	}

	// 2) Supervisor count with a reason: variance −8 posts, stock reads 92.
	rec, body := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/stock/counts",
		map[string]any{"itemId": appleID, "grade": "A", "countedQty": "92", "reason": "monthly cycle count"}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("count: %d %s", rec.Code, rec.Body.String())
	}
	if body["systemQty"] != "100" || body["countedQty"] != "92" || body["variance"] != "-8" || body["newQty"] != "92" {
		t.Fatalf("count response = %v", body)
	}
	e.ledgerCheck(t, ledger.StockItem, stockKey, "92")
	if n := e.auditCount(t, "stock.counted", appleID); n != 1 {
		t.Fatalf("stock.counted audit rows = %d, want 1", n)
	}

	// current stock reads 92 everywhere.
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodGet, "/stock/current", nil, "")
	appleA := ""
	for _, s := range body["stock"].([]any) {
		m := s.(map[string]any)
		if m["itemId"] == appleID {
			appleA = m["byGrade"].(map[string]any)["A"].(string)
		}
	}
	if appleA != "92" {
		t.Fatalf("current stock apple/A = %q, want 92", appleA)
	}

	// 3a) The M15 count-variance report shows −8, valued at rate 30 = −240. The
	// report is keyed by the count timestamp (now()), so query today.
	today := time.Now().Format("2006-01-02")
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/analytics/count-variance?from="+today+"&to="+today, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("count-variance report: %d", rec.Code)
	}
	found := false
	for _, r := range body["rows"].([]any) {
		m := r.(map[string]any)
		if m["itemId"] == appleID && m["grade"] == "A" {
			found = true
			if m["variance"] != "-8" || m["value"] != "-240" {
				t.Fatalf("count-variance row = %v (want variance -8 value -240)", m)
			}
		}
	}
	if !found {
		t.Fatalf("apple missing from count-variance report: %v", body["rows"])
	}

	// 3b) The next purchase list flags items not counted recently. Apple was
	// just counted (fresh, lastCountedAt set); beans has never been counted.
	if rec, _ := e.importIndent(t, blinkit, day, "", false, [][]any{
		indentHeader,
		{"JBP-01", "BLK-APL", "Apple", 50, "kg", 60},
		{"JBP-01", "BLK-BNS", "Beans", 25, "kg", 30},
	}); rec.Code != http.StatusCreated {
		t.Fatalf("indent import: %d", rec.Code)
	}
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/purchase-plans/generate?date="+day, nil, ""); rec.Code != http.StatusOK {
		t.Fatalf("plan generate: %d", rec.Code)
	}
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/purchase-plans/"+day, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("plan load: %d", rec.Code)
	}
	stale := map[string]bool{}
	hasCount := map[string]bool{}
	for _, l := range body["lines"].([]any) {
		m := l.(map[string]any)
		stale[m["itemId"].(string)] = m["countStale"].(bool)
		hasCount[m["itemId"].(string)] = m["lastCountedAt"] != nil
	}
	if stale[appleID] {
		t.Fatalf("apple flagged stale after a fresh count")
	}
	if !hasCount[appleID] {
		t.Fatalf("apple lastCountedAt missing after a count")
	}
	if !stale[beansID] {
		t.Fatalf("beans not flagged stale despite never being counted")
	}

	e.assertNoDrift(t)
}

// TestStockValuation covers the weighted-average stock valuation (FR-STK-10,
// TC-STK-08): two stock-ins of 100 kg @ 30 and 50 kg @ 36 leave 150 kg on hand,
// valued at the weighted average 32/kg = 4800.
func TestStockValuation(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)

	e.buyAndConfirm(t, appleID, "2026-08-20", "100", "30", 0)
	e.buyAndConfirm(t, appleID, "2026-08-21", "50", "36", 0)
	e.ledgerCheck(t, ledger.StockItem, appleID+"/A", "150")

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/analytics/stock-valuation", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("stock-valuation: %d %s", rec.Code, rec.Body.String())
	}
	found := false
	for _, r := range body["rows"].([]any) {
		m := r.(map[string]any)
		if m["itemId"] == appleID {
			found = true
			if m["onHand"] != "150" || m["avgRate"] != "32" || m["value"] != "4800" {
				t.Fatalf("valuation row = %v (want onHand 150 avgRate 32 value 4800)", m)
			}
		}
	}
	if !found {
		t.Fatalf("apple missing from valuation report: %v", body["rows"])
	}
}

// TestStockLotView covers the stock lot view (FR-STK-11, TC-STK-10): two apple
// lots from different vendors, one carrying excess-to-stock, both graded. Each
// lot lists received qty, grade split, rate, date, vendor, linked indent and an
// excess flag; the vendor and date filters narrow the list.
func TestStockLotView(t *testing.T) {
	e := newEnv(t)
	appleID, _, blinkit := e.seedCatalog(t)
	day := "2026-08-25"

	// An indent of 120 kg apple gives the lots a linked indent and sets the
	// requirement the excess split is measured against.
	if rec, _ := e.importIndent(t, blinkit, day, "", false, [][]any{
		indentHeader,
		{"JBP-01", "BLK-APL", "Apple", 120, "kg", 60},
	}); rec.Code != http.StatusCreated {
		t.Fatalf("indent import: %d", rec.Code)
	}

	_, v1Body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Lot Mandi 1", "type": "mandi", "phone": "9111100001"}, "")
	v1 := v1Body["id"].(string)
	_, v2Body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Lot Mandi 2", "type": "mandi", "phone": "9111100002"}, "")
	v2 := v2Body["id"].(string)

	// Lot 1 (V1): 100 kg — within the 120 requirement, no excess.
	lot1 := e.stockInConfirm(t, appleID, v1, day, "100", "30")
	// Lot 2 (V2): 50 kg — pushes past 120, so 30 kg is excess-to-stock.
	lot2 := e.stockInConfirm(t, appleID, v2, day, "50", "36")

	// Grade both, all good (a non-zero reject would need a video, TC-GRD-03).
	// Sum must equal the received qty.
	for _, g := range []struct {
		id, a, b, rej string
	}{{lot1, "80", "20", "0"}, {lot2, "40", "10", "0"}} {
		if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/gradings",
			map[string]any{"stockInId": g.id, "gradeA": g.a, "gradeB": g.b, "reject": g.rej}, ""); rec.Code != http.StatusCreated {
			t.Fatalf("grade %s: %d", g.id, rec.Code)
		}
	}

	// Full lot view for apple.
	rec, body := e.call(t, rbac.RoleSupervisor, http.MethodGet, "/stock/lots?item="+appleID, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("lot view: %d %s", rec.Code, rec.Body.String())
	}
	lots := body["lots"].([]any)
	if len(lots) != 2 {
		t.Fatalf("want 2 lots, got %d: %v", len(lots), lots)
	}
	byVendor := map[string]map[string]any{}
	for _, l := range lots {
		m := l.(map[string]any)
		byVendor[m["vendorId"].(string)] = m
	}
	l1, l2 := byVendor[v1], byVendor[v2]
	if l1 == nil || l2 == nil {
		t.Fatalf("both vendors' lots not present: %v", byVendor)
	}
	// V1 lot: received 100, no excess, graded, remaining = 80+20 = 100, linked indent.
	if l1["received"] != "100" || l1["rate"] != "30" || l1["isExcess"].(bool) ||
		l1["graded"] != true || l1["remaining"] != "100" {
		t.Fatalf("V1 lot = %v (want received 100 rate 30 no-excess graded remaining 100)", l1)
	}
	if len(l1["indents"].([]any)) == 0 {
		t.Fatalf("V1 lot has no linked indent: %v", l1)
	}
	// V2 lot: received 50, excess 30 identifiable, remaining = 40+10 = 50.
	if l2["received"] != "50" || l2["excessQty"] != "30" || !l2["isExcess"].(bool) || l2["remaining"] != "50" {
		t.Fatalf("V2 lot = %v (want received 50 excess 30 isExcess remaining 50)", l2)
	}

	// On-hand pool reconciles: A = 80+40 = 120, B = 20+10 = 30.
	onHand := body["onHand"].(map[string]any)
	if onHand["A"] != "120" || onHand["B"] != "30" {
		t.Fatalf("on-hand pool = %v (want A 120 B 30)", onHand)
	}

	// Filter by vendor V1 → only the V1 lot.
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodGet, "/stock/lots?item="+appleID+"&vendor="+v1, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("vendor filter: %d", rec.Code)
	}
	if vl := body["lots"].([]any); len(vl) != 1 || vl[0].(map[string]any)["vendorId"] != v1 {
		t.Fatalf("vendor filter = %v (want 1 lot for V1)", body["lots"])
	}

	// Filter by date: the fulfilment day returns both; a different day returns none.
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodGet, "/stock/lots?item="+appleID+"&date="+day, nil, "")
	if len(body["lots"].([]any)) != 2 {
		t.Fatalf("date filter (match) = %v (want 2)", body["lots"])
	}
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodGet, "/stock/lots?item="+appleID+"&date=2026-08-24", nil, "")
	if len(body["lots"].([]any)) != 0 {
		t.Fatalf("date filter (no match) = %v (want 0)", body["lots"])
	}
}

// stockInConfirm records a weighed-loose stock-in for an item+vendor on a date
// and confirms it, returning the stock-in id.
func (e *env) stockInConfirm(t *testing.T, itemID, vendorID, day, netQty, rate string) string {
	t.Helper()
	rec, body := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/stock-ins", map[string]any{
		"fulfilmentDate": day, "vendorId": vendorID, "itemId": itemID, "netQty": netQty, "rate": rate,
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("stock-in: %d %s", rec.Code, rec.Body.String())
	}
	id := body["id"].(string)
	// Request #6 + improvement #9: a receipt cannot enter stock until someone
	// OTHER than the person who recorded it has counted it. gateForTest picks
	// an independent gater; gating as the recorder is now correctly a 403.
	e.gateForTest(t, id)
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/stock-ins/"+id+"/confirm", nil, ""); rec.Code != http.StatusOK {
		t.Fatalf("confirm stock-in: %d", rec.Code)
	}
	return id
}

// gateStockIn puts a receipt through the goods-in gate. Multipart because the
// proof photo rides along with the count; the file part is omitted here since
// it is optional and most tests are not about the photo.
func (e *env) gateStockIn(t *testing.T, role, stockInID, verifiedQty string) (int, map[string]any) {
	t.Helper()
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	_ = mw.WriteField("verifiedQty", verifiedQty)
	_ = mw.Close()

	req := httptest.NewRequest(http.MethodPost, "/api/v1/stock-ins/"+stockInID+"/gate", &body)
	req.Header.Set("Authorization", "Bearer "+e.tokens[role])
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set(idem.Header, uuid.NewString())
	rec := httptest.NewRecorder()
	e.handler.ServeHTTP(rec, req)
	var parsed map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &parsed)
	if rec.Code != http.StatusOK && role == rbac.RoleSupervisor && verifiedQty != "" {
		// Surface the reason immediately; a silent gate failure shows up much
		// later as a confusing "not been through the gate" on confirm.
		t.Logf("gate %s returned %d: %s", stockInID, rec.Code, rec.Body.String())
	}
	return rec.Code, parsed
}
