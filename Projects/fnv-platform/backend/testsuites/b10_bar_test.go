package testsuites

import (
	"context"
	"net/http"
	"testing"

	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/platform/pgtest"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

// seedLabelTemplate inserts an active label template at a version for a channel
// (there is no template-CRUD endpoint yet — the BAR-03 editor is deferred).
func (e *env) seedLabelTemplate(t *testing.T, channelID string, version int) {
	t.Helper()
	pool := pgtest.Pool(t)
	ctx := context.Background()
	tx, err := tenancy.BeginPlatform(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `
		INSERT INTO label_templates (tenant_id, id, channel_id, version, config, active)
		VALUES ($1, $2, $3, $4, '{}'::jsonb, TRUE)`,
		e.tenantID, uuid.New(), uuid.MustParse(channelID), version); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
}

// TestPrintJobVersionAndReprintAudit covers FR-BAR-03 (the active template
// version is stamped on the print job, TC-BAR-03) and FR-BAR-07 (the reprint
// audit trail carries user, time, count and outcome, TC-BAR-07).
func TestPrintJobVersionAndReprintAudit(t *testing.T) {
	e := newEnv(t)
	appleID, _, blinkit := e.seedCatalog(t)
	day := "2026-09-05"

	_, vBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Label Mandi", "type": "mandi", "phone": "9555500001"}, "")
	vendorID := vBody["id"].(string)
	e.gradedStock(t, appleID, vendorID, day, "100")

	_, sBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/channels/"+blinkit+"/stores",
		map[string]any{"storeCode": "JBP-L1", "name": "Label Store"}, "")
	storeID := sBody["id"].(string)

	// Active Blinkit template at version 3 — the job must record this version.
	e.seedLabelTemplate(t, blinkit, 3)

	packerID := e.userID(t, rbac.RolePacker)
	_, wo := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/work-orders", map[string]any{
		"fulfilmentDate": day, "assignedUserId": packerID,
		"lines": []map[string]any{{
			"itemId": appleID, "grade": "A", "targetQty": "40", "packCount": 12,
			"channelId": blinkit, "storeId": storeID,
		}},
	}, "")
	_ = wo
	_, woList := e.call(t, rbac.RolePacker, http.MethodGet, "/work-orders?date="+day, nil, "")
	lineID := woList["workOrders"].([]any)[0].(map[string]any)["lines"].([]any)[0].(map[string]any)["id"].(string)

	// Original print by the Packer: count defaults to the pack count (12) and
	// the job records template version 3 (was always 0 before FR-BAR-03).
	rec, orig := e.call(t, rbac.RolePacker, http.MethodPost, "/work-order-lines/"+lineID+"/print-jobs", map[string]any{}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("print: %d %s", rec.Code, rec.Body.String())
	}
	if orig["count"].(float64) != 12 || orig["templateVersion"].(float64) != 3 {
		t.Fatalf("print job = %v (want count 12, templateVersion 3)", orig)
	}
	origID := orig["id"].(string)

	// Supervisor reprints 5 labels, referencing the original.
	rec, _ = e.call(t, rbac.RoleSupervisor, http.MethodPost, "/work-order-lines/"+lineID+"/print-jobs",
		map[string]any{"count": 5, "reprintOfId": origID}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("reprint: %d %s", rec.Code, rec.Body.String())
	}

	// Reprint audit trail: newest first, with user, count, version and reprint flag.
	rec, body := e.call(t, rbac.RoleSupervisor, http.MethodGet, "/work-order-lines/"+lineID+"/print-jobs", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("audit: %d", rec.Code)
	}
	jobs := body["jobs"].([]any)
	if len(jobs) != 2 {
		t.Fatalf("want 2 jobs, got %d: %v", len(jobs), jobs)
	}
	reprint := jobs[0].(map[string]any)
	original := jobs[1].(map[string]any)
	if reprint["reprint"] != true || reprint["count"].(float64) != 5 || reprint["templateVersion"].(float64) != 3 {
		t.Fatalf("reprint row = %v (want reprint true, count 5, version 3)", reprint)
	}
	if original["reprint"] != false || original["count"].(float64) != 12 {
		t.Fatalf("original row = %v (want reprint false, count 12)", original)
	}
	if reprint["by"] == nil || original["by"] == nil {
		t.Fatalf("audit rows missing the capturing user: %v", jobs)
	}
}
