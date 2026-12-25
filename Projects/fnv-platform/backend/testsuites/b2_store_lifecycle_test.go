package testsuites

import (
	"net/http"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// findStore returns the store with the given code from a GET /stores body.
func findStore(stores []any, code string) map[string]any {
	for _, s := range stores {
		m := s.(map[string]any)
		if m["storeCode"] == code {
			return m
		}
	}
	return nil
}

// TC-CHN-03 / FR-CHN-03: a store can be edited and deactivated; a deactivated
// store is excluded from import mapping (its rows are rejected, not failed, and
// its record + history stay intact); reactivating it makes imports map again.
func TestStoreEditDeactivateReactivateAndImportExclusion(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)

	// Create a store manually.
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost,
		"/channels/"+blinkit+"/stores",
		map[string]any{"storeCode": "JBP-01", "name": "Wright Town", "city": "Jabalpur", "address": "Old Bus Stand"}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create store: %d %s", rec.Code, rec.Body.String())
	}
	storeID := body["id"].(string)

	// Edit name/city/address via PATCH.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPatch,
		"/channels/"+blinkit+"/stores/"+storeID,
		map[string]any{"name": "Wright Town Hub", "city": "Jabalpur City", "address": "Napier Town"}, "")
	if rec.Code != http.StatusOK || body["ok"] != true {
		t.Fatalf("edit store: %d %s", rec.Code, rec.Body.String())
	}
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/channels/"+blinkit+"/stores", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatal(rec.Code)
	}
	s := findStore(body["stores"].([]any), "JBP-01")
	if s == nil {
		t.Fatal("store JBP-01 missing after edit")
	}
	if s["name"] != "Wright Town Hub" || s["city"] != "Jabalpur City" || s["address"] != "Napier Town" {
		t.Fatalf("edit not persisted: %v", s)
	}
	if s["status"] != "active" {
		t.Fatalf("store should still be active: %v", s["status"])
	}

	// Deactivate the store.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPatch,
		"/channels/"+blinkit+"/stores/"+storeID,
		map[string]any{"status": "inactive"}, "")
	if rec.Code != http.StatusOK || body["ok"] != true {
		t.Fatalf("deactivate: %d %s", rec.Code, rec.Body.String())
	}
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/channels/"+blinkit+"/stores", nil, "")
	s = findStore(body["stores"].([]any), "JBP-01")
	if s == nil || s["status"] != "inactive" {
		t.Fatalf("store not deactivated: %v", s)
	}

	// Import an indent: the deactivated store's line is REJECTED with the
	// "is deactivated" reason; an unknown code on a different (active,
	// auto-created) store still quarantines; the whole import does NOT fail.
	rec, body = e.importIndent(t, blinkit, "2026-07-16", "", false, [][]any{
		indentHeader,
		{"JBP-01", "BLK-APL", "Apple", 40, "kg", 62},        // deactivated store → rejected
		{"JBP-99", "BLK-NEW", "Dragon fruit", 6, "kg", 120}, // active auto-created store, unknown code → quarantine
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("import: %d %s", rec.Code, rec.Body.String())
	}
	summary := body["summary"].(map[string]any)
	if summary["matched"].(float64) != 0 {
		t.Fatalf("no line should match while store is deactivated: %v", summary)
	}
	if summary["quarantined"].(float64) != 1 {
		t.Fatalf("unaffected unknown-code line should still quarantine: %v", summary)
	}
	rejected := summary["rejected"].([]any)
	if len(rejected) != 1 {
		t.Fatalf("expected 1 rejected row, got %v", rejected)
	}
	if reason := rejected[0].(map[string]any)["Reason"].(string); reason != "store JBP-01 is deactivated" {
		t.Fatalf("reject reason = %q, want \"store JBP-01 is deactivated\"", reason)
	}

	// The deactivated store's record and identity are intact: still present,
	// still inactive, still carrying the edited details (history preserved —
	// the row was never removed, only excluded from mapping).
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/channels/"+blinkit+"/stores", nil, "")
	s = findStore(body["stores"].([]any), "JBP-01")
	if s == nil || s["status"] != "inactive" || s["name"] != "Wright Town Hub" {
		t.Fatalf("deactivated store record not intact: %v", s)
	}

	// Reactivate the store; imports now map its lines normally.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPatch,
		"/channels/"+blinkit+"/stores/"+storeID,
		map[string]any{"status": "active"}, "")
	if rec.Code != http.StatusOK || body["ok"] != true {
		t.Fatalf("reactivate: %d %s", rec.Code, rec.Body.String())
	}
	rec, body = e.importIndent(t, blinkit, "2026-07-17", "", false, [][]any{
		indentHeader,
		{"JBP-01", "BLK-APL", "Apple", 40, "kg", 62},
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("post-reactivation import: %d %s", rec.Code, rec.Body.String())
	}
	summary = body["summary"].(map[string]any)
	if summary["matched"].(float64) != 1 {
		t.Fatalf("line should map after reactivation: %v", summary)
	}
	if len(summary["rejected"].([]any)) != 0 {
		t.Fatalf("no rejects after reactivation: %v", summary["rejected"])
	}
}
