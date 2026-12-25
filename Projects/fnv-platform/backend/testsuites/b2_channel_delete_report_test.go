package testsuites

import (
	"context"
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/platform/pgtest"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

// TC-CHN-06 / FR-CHN-06: an empty channel and an empty store hard-delete
// cleanly (200), but a store or channel carrying transactional history is
// blocked with an explanatory 409 and the record survives — deactivate is the
// alternative for in-use stores.

// TestDeleteEmptyStoreAndChannel: a freshly-created channel with a single
// history-free store deletes both the store and then the channel.
func TestDeleteEmptyStoreAndChannel(t *testing.T) {
	e := newEnv(t)

	// A brand-new empty channel.
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/channels",
		map[string]any{"name": "Test Mart", "code": "TESTMART", "idScheme": "own"}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create channel: %d %s", rec.Code, rec.Body.String())
	}
	channelID := body["id"].(string)

	// A store on it, with no orders.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost,
		"/channels/"+channelID+"/stores",
		map[string]any{"storeCode": "TM-01", "name": "Test Store"}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create store: %d %s", rec.Code, rec.Body.String())
	}
	storeID := body["id"].(string)

	// Delete the store — no history, so it succeeds.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodDelete,
		"/channels/"+channelID+"/stores/"+storeID, nil, "")
	if rec.Code != http.StatusOK || body["ok"] != true {
		t.Fatalf("delete empty store: %d %s", rec.Code, rec.Body.String())
	}
	// The store row is gone.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/channels/"+channelID+"/stores", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatal(rec.Code)
	}
	if s := findStore(body["stores"].([]any), "TM-01"); s != nil {
		t.Fatalf("store TM-01 should be gone after delete, got %v", s)
	}

	// Delete the now-empty channel — succeeds.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodDelete, "/channels/"+channelID, nil, "")
	if rec.Code != http.StatusOK || body["ok"] != true {
		t.Fatalf("delete empty channel: %d %s", rec.Code, rec.Body.String())
	}
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/channels", nil, "")
	for _, c := range body["channels"].([]any) {
		if c.(map[string]any)["code"] == "TESTMART" {
			t.Fatal("channel TESTMART should be gone after delete")
		}
	}
}

// TestDeleteStoreWithHistoryBlocked: importing an indent creates a PO against
// the store; deleting the store is then blocked with a 409 whose message names
// the store and the deactivate alternative, and the store record stays.
func TestDeleteStoreWithHistoryBlocked(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)

	// Manually create a store, then import an indent for it → creates pos row.
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost,
		"/channels/"+blinkit+"/stores",
		map[string]any{"storeCode": "JBP-01", "name": "Wright Town", "city": "Jabalpur"}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create store: %d %s", rec.Code, rec.Body.String())
	}
	storeID := body["id"].(string)

	rec, _ = e.importIndent(t, blinkit, "2026-07-16", "", false, [][]any{
		indentHeader,
		{"JBP-01", "BLK-APL", "Apple", 40, "kg", 62},
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("import: %d %s", rec.Code, rec.Body.String())
	}

	// Delete is blocked: the store now has purchase history.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodDelete,
		"/channels/"+blinkit+"/stores/"+storeID, nil, "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("delete store with history: want 409, got %d %s", rec.Code, rec.Body.String())
	}
	if msg, _ := body["error"].(string); msg != "Store JBP-01 has purchase/dispatch/invoice history and can't be deleted — deactivate it instead." {
		t.Fatalf("unexpected 409 message: %q", msg)
	}

	// The store survives the blocked delete.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/channels/"+blinkit+"/stores", nil, "")
	if s := findStore(body["stores"].([]any), "JBP-01"); s == nil {
		t.Fatal("store JBP-01 must survive a blocked delete")
	}
}

// TestDeleteChannelWithHistoryBlocked: a seeded channel (Blinkit) with an
// imported indent is blocked from deletion with the explanatory 409 and the
// channel record stays.
func TestDeleteChannelWithHistoryBlocked(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)

	// Give Blinkit a store + an imported indent (stores alone already block it).
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost,
		"/channels/"+blinkit+"/stores",
		map[string]any{"storeCode": "JBP-01", "name": "Wright Town"}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("create store: %d", rec.Code)
	}
	if rec, _ := e.importIndent(t, blinkit, "2026-07-16", "", false, [][]any{
		indentHeader,
		{"JBP-01", "BLK-APL", "Apple", 40, "kg", 62},
	}); rec.Code != http.StatusCreated {
		t.Fatalf("import: %d", rec.Code)
	}

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodDelete, "/channels/"+blinkit, nil, "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("delete channel with history: want 409, got %d %s", rec.Code, rec.Body.String())
	}
	if msg, _ := body["error"].(string); msg != "Channel Blinkit has stores and transactional history and can't be deleted." {
		t.Fatalf("unexpected 409 message: %q", msg)
	}

	// The channel survives.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/channels", nil, "")
	found := false
	for _, c := range body["channels"].([]any) {
		if c.(map[string]any)["code"] == "BLINKIT" {
			found = true
		}
	}
	if !found {
		t.Fatal("Blinkit must survive a blocked delete")
	}
}

// TC-CHN-07 / FR-CHN-07: the channel store-report aggregates each store's
// ordered/delivered/fill% over the trailing 30 days and excludes data older
// than 30 days. Seeds two stores on one channel with POs + dispatch across an
// in-window and an out-of-window date, plus an RTV not-sent line that reduces
// delivered, and asserts the exact per-store figures.
func TestChannelStoreReport(t *testing.T) {
	e := newEnv(t)
	ctx := tenancy.WithScope(context.Background(), tenancy.Scope{TenantID: e.tenantID})
	pool := pgtest.Pool(t)

	inWindow := time.Now().AddDate(0, 0, -5).Format("2006-01-02")
	outWindow := time.Now().AddDate(0, 0, -45).Format("2006-01-02")

	tx, err := tenancy.Begin(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	exec := func(sql string, args ...any) {
		if _, err := tx.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("seed exec failed: %v\nSQL: %s", err, sql)
		}
	}

	channelID := uuid.New()
	storeA := uuid.New()
	storeB := uuid.New()
	itemID := uuid.New()
	driverID := uuid.New()
	roleID := uuid.New()

	exec(`INSERT INTO roles (tenant_id, id, name) VALUES (current_tenant(), $1, 'seed-driver')`, roleID)
	exec(`INSERT INTO users (tenant_id, id, name, phone, role_id) VALUES (current_tenant(), $1, 'Seed Driver', '9000090009', $2)`, driverID, roleID)
	exec(`INSERT INTO channels (tenant_id, id, name, code, id_scheme) VALUES (current_tenant(), $1, 'ReportCo', 'REPORTCO', 'own')`, channelID)
	exec(`INSERT INTO stores (tenant_id, id, channel_id, store_code) VALUES (current_tenant(), $1, $2, 'RC-A')`, storeA, channelID)
	exec(`INSERT INTO stores (tenant_id, id, channel_id, store_code) VALUES (current_tenant(), $1, $2, 'RC-B')`, storeB, channelID)
	exec(`INSERT INTO items (tenant_id, id, product_code, name_en, name_hi, base_uom) VALUES (current_tenant(), $1, 'RTOM', 'Tomato', 'टमाटर', 'kg')`, itemID)

	// Helper to plant one day's ordered + dispatched for a store.
	seedDay := func(storeID uuid.UUID, date string, ordered, dispatched, notSent float64) {
		indentID := uuid.New()
		poID := uuid.New()
		dispatchID := uuid.New()
		dispatchLineID := uuid.New()
		exec(`INSERT INTO indents (tenant_id, id, channel_id, fulfilment_date, status)
		      VALUES (current_tenant(), $1, $2, $3, 'active')`, indentID, channelID, date)
		exec(`INSERT INTO pos (tenant_id, id, indent_id, store_id, status)
		      VALUES (current_tenant(), $1, $2, $3, 'active')`, poID, indentID, storeID)
		exec(`INSERT INTO po_lines (tenant_id, id, po_id, item_id, channel_code, ordered_qty, base_qty, rate)
		      VALUES (current_tenant(), $1, $2, $3, 'RC', $4, $4, 20)`, uuid.New(), poID, itemID, ordered)
		exec(`INSERT INTO dispatches (tenant_id, id, fulfilment_date, driver_user_id, vehicle_number, status)
		      VALUES (current_tenant(), $1, $2, $3, 'MP20AB1234', 'confirmed')`, dispatchID, date, driverID)
		exec(`INSERT INTO dispatch_lines (tenant_id, id, dispatch_id, store_id, item_id, grade, qty)
		      VALUES (current_tenant(), $1, $2, $3, $4, 'A', $5)`, dispatchLineID, dispatchID, storeID, itemID, dispatched)
		if notSent > 0 {
			noteID := uuid.New()
			exec(`INSERT INTO rtv_notes (tenant_id, id, dispatch_id, store_id, source, created_by)
			      VALUES (current_tenant(), $1, $2, $3, 'driver', $4)`, noteID, dispatchID, storeID, driverID)
			exec(`INSERT INTO rtv_lines (tenant_id, id, rtv_note_id, dispatch_line_id, type, reason_code, qty, loss_value)
			      VALUES (current_tenant(), $1, $2, $3, 'not_sent', '', $4, 0)`, uuid.New(), noteID, dispatchLineID, notSent)
		}
	}

	// Store A, in-window: ordered 100, dispatched 90, not-sent 10 → delivered 80, fill 80%.
	seedDay(storeA, inWindow, 100, 90, 10)
	// Store A, OUT of window: must be excluded entirely.
	seedDay(storeA, outWindow, 500, 500, 0)
	// Store B, in-window: ordered 50, dispatched 50, no returns → delivered 50, fill 100%.
	seedDay(storeB, inWindow, 50, 50, 0)

	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet,
		"/channels/"+channelID.String()+"/store-report", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("store-report: %d %s", rec.Code, rec.Body.String())
	}
	rows := body["rows"].([]any)
	byCode := map[string]map[string]any{}
	for _, r := range rows {
		m := r.(map[string]any)
		byCode[m["storeCode"].(string)] = m
	}

	a := byCode["RC-A"]
	if a == nil {
		t.Fatalf("RC-A missing from report: %v", rows)
	}
	// Only the in-window day counts: ordered 100 (not 600), delivered 80, fill 80.
	if a["ordered"] != "100" {
		t.Fatalf("RC-A ordered = %v, want 100 (out-of-window 500 must be excluded)", a["ordered"])
	}
	if a["delivered"] != "80" {
		t.Fatalf("RC-A delivered = %v, want 80", a["delivered"])
	}
	if a["fillPct"] != "80" {
		t.Fatalf("RC-A fillPct = %v, want 80", a["fillPct"])
	}

	b := byCode["RC-B"]
	if b == nil {
		t.Fatalf("RC-B missing from report: %v", rows)
	}
	if b["ordered"] != "50" || b["delivered"] != "50" || b["fillPct"] != "100" {
		t.Fatalf("RC-B = %v, want ordered 50 / delivered 50 / fill 100", b)
	}
}
