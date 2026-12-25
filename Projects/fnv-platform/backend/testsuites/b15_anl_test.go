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

// seedWastage inserts a wastage record for an item (the natural flows need
// grading/packing/RTV; here we seed directly for the report test).
func (e *env) seedWastage(t *testing.T, itemID, source, qty string) {
	t.Helper()
	pool := pgtest.Pool(t)
	ctx := context.Background()
	tx, err := tenancy.BeginPlatform(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `
		INSERT INTO wastage_records (tenant_id, id, source, ref_id, item_id, qty)
		VALUES ($1, $2, $3, $4, $5, $6)`,
		e.tenantID, uuid.New(), source, uuid.New(), uuid.MustParse(itemID), qty); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
}

// TestWastageThroughputAndItemFilter covers FR-ANL-03 (wastage as a percentage
// of throughput, TC-ANL-03) and FR-ANL-06 (an item filter that the export
// honours, TC-ANL-05).
func TestWastageThroughputAndItemFilter(t *testing.T) {
	e := newEnv(t)
	appleID, beansID, _ := e.seedCatalog(t)
	today := time.Now().Format("2006-01-02")

	_, vBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Wastage Mandi", "type": "mandi", "phone": "9888800001"}, "")
	vendorID := vBody["id"].(string)
	// Received (throughput) this period: apple 100, beans 80.
	e.stockInConfirm(t, appleID, vendorID, today, "100", "30")
	e.stockInConfirm(t, beansID, vendorID, today, "80", "40")
	// Wastage: apple 10 (10% of 100), beans 8 (10% of 80).
	e.seedWastage(t, appleID, "grading", "10")
	e.seedWastage(t, beansID, "packing", "8")

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/analytics/wastage?from="+today+"&to="+today, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("wastage: %d", rec.Code)
	}
	byItem := map[string]map[string]any{}
	for _, r := range body["rows"].([]any) {
		m := r.(map[string]any)
		byItem[m["itemId"].(string)] = m
	}
	if a := byItem[appleID]; a == nil || a["qty"] != "10" || a["pctOfThroughput"] != "10" {
		t.Fatalf("apple wastage row = %v (want qty 10, pct 10)", byItem[appleID])
	}
	if b := byItem[beansID]; b == nil || b["pctOfThroughput"] != "10" {
		t.Fatalf("beans wastage row = %v (want pct 10)", byItem[beansID])
	}

	// FR-ANL-06: filtering to apple returns only apple's rows.
	_, filtered := e.call(t, rbac.RoleAdmin, http.MethodGet,
		"/analytics/wastage?from="+today+"&to="+today+"&items="+appleID, nil, "")
	frows := filtered["rows"].([]any)
	if len(frows) != 1 || frows[0].(map[string]any)["itemId"] != appleID {
		t.Fatalf("item-filtered wastage = %v (want only apple)", frows)
	}
}
