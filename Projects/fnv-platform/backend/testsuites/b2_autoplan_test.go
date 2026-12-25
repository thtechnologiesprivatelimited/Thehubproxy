package testsuites

import (
	"net/http"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// Importing an indent must leave the buying list ready with no manual step.
// The whole point is that the admin panel is used only to upload the file;
// buying then happens on the phone without anyone pressing "generate".
func TestImportAutoBuildsTheBuyingList(t *testing.T) {
	e := newEnv(t)
	apple, _, blinkit := e.seedCatalog(t)

	rec, _ := e.importIndent(t, blinkit, "2026-10-01", "", false, [][]any{
		indentHeader,
		{"JBP-01", "BLK-APL", "Apple", 40, "kg", 62},
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("import: %d %s", rec.Code, rec.Body.String())
	}

	// The plan is queried directly — NOT generated — and must already hold the
	// imported item.
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/purchase-plans/2026-10-01", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("plan fetch: %d %s", rec.Code, rec.Body.String())
	}
	lines := body["lines"].([]any)
	found := false
	for _, l := range lines {
		if l.(map[string]any)["itemId"].(string) == apple {
			found = true
		}
	}
	if !found {
		t.Fatalf("the buying list was not built on import: %v", lines)
	}
}

// Resolving a quarantined row is also new demand, so the buying list must pick
// it up without a manual generate either.
func TestResolvingAQuarantineRebuildsTheBuyingList(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)

	rec, body := e.importIndent(t, blinkit, "2026-10-02", "", false, [][]any{
		indentHeader,
		{"JBP-01", "BLK-NEW", "Dragon Fruit", 3, "250 g", 90}, // unknown, weight → auto-created
		{"JBP-01", "BLK-COUNT", "Mystery", 2, "2 units", 20},  // unknown, no weight → quarantined
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("import: %d %s", rec.Code, rec.Body.String())
	}
	indentID := body["indentId"].(string)

	// The count-only row is in quarantine; resolve it by creating an item with
	// an explicit pack weight.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/indents/"+indentID+"/quarantine", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("quarantine list: %d", rec.Code)
	}
	rowID := body["rows"].([]any)[0].(map[string]any)["id"].(string)
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/quarantine/"+rowID+"/resolve",
		map[string]any{"newItem": map[string]any{"productCode": "MYST", "nameEn": "Mystery"}, "packKg": 0.5}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("resolve: %d %s", rec.Code, rec.Body.String())
	}
	resolvedItem := body["itemId"].(string)

	// No generate call — the plan must already carry the resolved item.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/purchase-plans/2026-10-02", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("plan fetch: %d", rec.Code)
	}
	found := false
	for _, l := range body["lines"].([]any) {
		if l.(map[string]any)["itemId"].(string) == resolvedItem {
			found = true
		}
	}
	if !found {
		t.Fatal("resolving a quarantine did not reach the buying list")
	}
}
