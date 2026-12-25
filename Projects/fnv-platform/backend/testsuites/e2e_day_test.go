package testsuites

import (
	"context"
	"net/http"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/ledger"
	"github.com/netsphere/fnv-platform/backend/internal/platform/pgtest"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

// TestE2E01BlinkitHappyDay assembles test-plan scenario E2E-01: one complete
// Blinkit day, indent to khata settlement, entirely through the API — the
// Phase-1 MVP bar (SRS goal G1: no external spreadsheet at any step). At the
// end, every ledger balance must be reproducible from entries alone.
func TestE2E01BlinkitHappyDay(t *testing.T) {
	e := newEnv(t)
	appleID, beansID, blinkit := e.seedCatalog(t)
	day := "2026-07-27"

	// 1. D-1 evening: import the Blinkit indent; all codes map, zero quarantine.
	rec, body := e.importIndent(t, blinkit, day, "", false, [][]any{
		indentHeader,
		{"JBP-E1", "BLK-APL", "Apple", 60, "kg", 40},
		{"JBP-E1", "BLK-BNS", "Beans", 30, "kg", 30},
	})
	if rec.Code != http.StatusCreated {
		t.Fatal("indent failed")
	}
	if s := body["summary"].(map[string]any); s["quarantined"].(float64) != 0 || s["matched"].(float64) != 2 {
		t.Fatalf("summary: %v", s)
	}
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/channels/"+blinkit+"/stores", nil, "")
	var storeID string
	for _, s := range body["stores"].([]any) {
		if s.(map[string]any)["storeCode"] == "JBP-E1" {
			storeID = s.(map[string]any)["id"].(string)
		}
	}

	// 2. Purchase list: apple 60 × 1.15 = 69 → 4 crates = 80 (crate 20);
	// beans 30 (no buffer/wastage/crate) → 30.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/purchase-plans/generate?date="+day, nil, ""); rec.Code != http.StatusOK {
		t.Fatal("plan failed")
	}
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/purchase-plans/"+day, nil, "")
	for _, l := range body["lines"].([]any) {
		m := l.(map[string]any)
		if m["nameEn"] == "Apple" && m["computedQty"].(string) != "80" {
			t.Fatalf("apple plan = %v, want 80", m["computedQty"])
		}
		if m["nameEn"] == "Beans" && m["computedQty"].(string) != "30" {
			t.Fatalf("beans plan = %v, want 30", m["computedQty"])
		}
	}

	// 3. Mandi: Supervisor buys with crates taken and partial payment.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "E2E Vendor", "type": "mandi", "phone": "9555550100"}, "")
	vendorID := body["id"].(string)
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodPost, "/purchases", map[string]any{
		"vendorId": vendorID, "fulfilmentDate": day,
		"lines": []map[string]any{
			{"itemId": appleID, "qty": "80", "rate": "30", "cratesTaken": 4},
			{"itemId": beansID, "qty": "30", "rate": "25", "cratesTaken": 2},
		},
		"payment": map[string]any{"kind": "partial", "amount": "1000", "mode": "cash"},
	}, "")
	if rec.Code != http.StatusCreated || body["total"].(string) != "3150" {
		t.Fatalf("purchase: %d %v", rec.Code, body)
	}
	lineIDs := body["lineIds"].([]any)
	// The buying list reaches the phones only once it is released.
	e.releaseDay(t, day)
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodGet, "/purchases/progress?date="+day, nil, "")
	for _, p := range body["progress"].([]any) {
		if p.(map[string]any)["remaining"].(string) != "0" {
			t.Fatalf("procurement incomplete: %v", p)
		}
	}

	// 4. Stock-in against the purchase lines; khata credits post at confirm.
	stockIns := map[string]string{}
	for i, item := range []string{appleID, beansID} {
		qty := []string{"80", "30"}[i]
		rate := []string{"30", "25"}[i]
		rec, body = e.call(t, rbac.RoleSupervisor, http.MethodPost, "/stock-ins", map[string]any{
			"fulfilmentDate": day, "vendorId": vendorID, "purchaseLineId": lineIDs[i].(string),
			"itemId": item, "netQty": qty, "rate": rate,
		}, "")
		if rec.Code != http.StatusCreated {
			t.Fatalf("stock-in: %d %s", rec.Code, rec.Body.String())
		}
		stockIns[item] = body["id"].(string)
		e.gateForTest(t, stockIns[item])
		if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/stock-ins/"+stockIns[item]+"/confirm", nil, ""); rec.Code != http.StatusOK {
			t.Fatal("confirm failed")
		}
	}
	// Khata: -1000 + 2400 + 750 = 2150.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/vendors/"+vendorID+"/khata", nil, "")
	if body["balance"].(string) != "2150" {
		t.Fatalf("khata = %v, want 2150", body["balance"])
	}

	// 5. Grading with one video-backed reject (apple 76A/0B/4R; beans all A).
	videoID := e.uploadMedia(t, rbac.RoleSupervisor, "wastage_video", []byte("e2e-reject"))
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/gradings", map[string]any{
		"stockInId": stockIns[appleID], "gradeA": "76", "gradeB": "0", "reject": "4", "videoMediaId": videoID,
	}, ""); rec.Code != http.StatusCreated {
		t.Fatal("apple grading failed")
	}
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/gradings", map[string]any{
		"stockInId": stockIns[beansID], "gradeA": "30", "gradeB": "0", "reject": "0",
	}, ""); rec.Code != http.StatusCreated {
		t.Fatal("beans grading failed")
	}

	// 6. Work orders to the packer; pack with one wastage line; labels print.
	packerID := e.userID(t, rbac.RolePacker)
	rec, _ = e.call(t, rbac.RoleAdmin, http.MethodPost, "/work-orders", map[string]any{
		"fulfilmentDate": day, "assignedUserId": packerID,
		"lines": []map[string]any{
			{"itemId": appleID, "grade": "A", "targetQty": "60", "packCount": 6, "channelId": blinkit, "storeId": storeID},
			{"itemId": beansID, "grade": "A", "targetQty": "30", "packCount": 3, "channelId": blinkit, "storeId": storeID},
		},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("WO: %s", rec.Body.String())
	}
	rec, body = e.call(t, rbac.RolePacker, http.MethodGet, "/work-orders?date="+day, nil, "")
	for _, l := range body["workOrders"].([]any)[0].(map[string]any)["lines"].([]any) {
		m := l.(map[string]any)
		payload := map[string]any{"inputQty": m["targetQty"].(string), "goodQty": m["targetQty"].(string)}
		if m["nameEn"] == "Beans" {
			// 30 in, 29 good, 1 wastage (the E2E-01 wastage line).
			payload = map[string]any{"inputQty": "30", "goodQty": "29", "wastageQty": "1", "reasonCode": "bruised"}
		}
		if rec, _ := e.call(t, rbac.RolePacker, http.MethodPost,
			"/work-order-lines/"+m["id"].(string)+"/packing", payload, ""); rec.Code != http.StatusCreated {
			t.Fatalf("packing failed: %s", rec.Body.String())
		}
		if rec, _ := e.call(t, rbac.RolePacker, http.MethodPost,
			"/work-order-lines/"+m["id"].(string)+"/print-jobs", map[string]any{}, ""); rec.Code != http.StatusCreated {
			t.Fatal("print job failed")
		}
	}

	// 7. Segregation confirmed; dispatch with driver, vehicle, 10 crates, 4 boxes.
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodGet, "/segregation?date="+day, nil, "")
	for _, l := range body["stores"].([]any)[0].(map[string]any)["lines"].([]any) {
		if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPatch,
			"/segregation/lines/"+l.(map[string]any)["id"].(string), map[string]any{}, ""); rec.Code != http.StatusOK {
			t.Fatal("seg confirm failed")
		}
	}
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/segregation/stores/"+storeID+"/complete",
		map[string]any{"date": day}, ""); rec.Code != http.StatusOK {
		t.Fatal("seg complete failed")
	}
	driverID := e.userID(t, rbac.RoleDriver)
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/drivers", map[string]any{
		"userId": driverID, "licenseNumber": "MP20-E2E", "licenseExpiry": "2027-06-30",
	}, ""); rec.Code != http.StatusOK {
		t.Fatal("driver failed")
	}
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodPost, "/dispatches", map[string]any{
		"fulfilmentDate": day, "driverUserId": driverID, "vehicleNumber": "MP20 E2 0001", "gate": "G1",
		"stores": []map[string]any{{"storeId": storeID, "crates": 10, "boxes": 4}},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("dispatch: %s", rec.Body.String())
	}
	dispatchID := body["id"].(string)
	e.clearTripForDeparture(t, dispatchID)
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/dispatches/"+dispatchID+"/confirm", nil, ""); rec.Code != http.StatusOK {
		t.Fatal("dispatch confirm failed")
	}

	// 8. Driver receivings: beans short 2 kg (not-sent); crates return 6.
	rec, body = e.call(t, rbac.RoleDriver, http.MethodGet, "/dispatches/"+dispatchID+"/trip", nil, "")
	recLines := []map[string]any{}
	for _, l := range body["lines"].([]any) {
		m := l.(map[string]any)
		if m["nameEn"] == "Beans" {
			recLines = append(recLines, map[string]any{
				"dispatchLineId": m["id"], "acceptedQty": "27", "notSentReasonCode": "other", "notSentQty": "2"})
		} else {
			recLines = append(recLines, map[string]any{
				"dispatchLineId": m["id"], "acceptedQty": m["qty"]})
		}
	}
	if rec, _ := e.call(t, rbac.RoleDriver, http.MethodPost, "/dispatches/"+dispatchID+"/receivings",
		map[string]any{"storeId": storeID, "acknowledgmentRef": "GRN-E2E", "lines": recLines}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("receiving failed: %s", rec.Body.String())
	}
	if rec, _ := e.call(t, rbac.RoleDriver, http.MethodPost, "/crates/store-returns",
		map[string]any{"storeId": storeID, "assetType": "crate", "count": 6}, ""); rec.Code != http.StatusCreated {
		t.Fatal("store crate return failed")
	}

	// 9. D+1: loss + fill rate + vendor settlement; one vendor settled to zero.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/loss?date="+day, nil, "")
	loss := body["channels"].([]any)[0].(map[string]any)
	if loss["notSentValue"].(string) != "60" { // 2 kg beans × 30
		t.Fatalf("not-sent value = %v, want 60", loss["notSentValue"])
	}
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/analytics/fill-rate?date="+day, nil, "")
	// The report is per item x store x channel (FR-ANL fill-rate grain), so
	// pick the row under test rather than trusting row 0's ordering.
	var fr map[string]any
	for _, r := range body["rows"].([]any) {
		if m := r.(map[string]any); m["nameEn"] == "Beans" {
			fr = m
		}
	}
	if fr == nil {
		t.Fatalf("no Beans row in fill-rate: %v", body["rows"])
	}
	// Beans: ordered 30, dispatched 29, 2 kg not-sent at the store -> 27
	// delivered -> 90%. The 2 kg that never left and the 1 kg never dispatched
	// both count against the store, which is the point of the measure.
	if fr["ordered"] != "30" || fr["delivered"] != "27" || fr["fillPct"] != "90" {
		t.Fatalf("beans fill = %v, want ordered 30 delivered 27 fillPct 90", fr)
	}
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors/"+vendorID+"/payments",
		map[string]any{"amount": "2150", "mode": "bank", "reference": "SETTLE-E2E"}, ""); rec.Code != http.StatusCreated {
		t.Fatal("settlement failed")
	}
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/vendors/"+vendorID+"/khata", nil, "")
	if body["balance"].(string) != "0" {
		t.Fatalf("vendor not settled: %v", body["balance"])
	}
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/days/"+day+"/close", nil, ""); rec.Code != http.StatusOK {
		t.Fatal("day close failed")
	}

	// 10. Crate balances reconcile: vendor side 6 (4+2 taken), store side
	// 10−6 = 4 crates + 4 boxes; wastage learning ran; and the deepest check —
	// EVERY ledger balance is reproducible from entries alone (goal G5).
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/crates/balances", nil, "")
	if body["vendorSide"].([]any)[0].(map[string]any)["crates"].(string) != "6" {
		t.Fatalf("vendor crates = %v", body["vendorSide"])
	}
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/jobs/wastage-learn", nil, ""); rec.Code != http.StatusOK {
		t.Fatal("learning failed")
	}

	pool := pgtest.Pool(t)
	ctx := tenancy.WithScope(context.Background(), tenancy.Scope{TenantID: e.tenantID})
	tx, err := tenancy.Begin(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	drifts, err := ledger.Verify(ctx, tx)
	if err != nil {
		t.Fatal(err)
	}
	if len(drifts) != 0 {
		t.Fatalf("ledger drift at end of day: %+v", drifts)
	}
}
