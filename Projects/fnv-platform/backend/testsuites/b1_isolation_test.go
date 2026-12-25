package testsuites

import (
	"net/http"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// Regression for the cross-tenant leak the non-superuser test role exposed:
// tenant B's admin must see NOTHING of tenant A's masters or khata, on every
// B1 read endpoint (FR-TEN-01, FR-NFR-09).
func TestCrossTenantReadsAreEmpty(t *testing.T) {
	tenantA := newEnv(t)
	tenantB := newEnv(t)

	// Tenant A gets a vendor with an outstanding balance and an item.
	rec, body := tenantA.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Isolated Traders", "type": "mandi", "phone": "9333333333", "openingBalance": "9000"}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("seed vendor: %d", rec.Code)
	}
	vendorID := body["id"].(string)
	if rec, _ := tenantA.call(t, rbac.RoleAdmin, http.MethodPost, "/items",
		map[string]any{"productCode": "ISO-01", "nameEn": "Isolated Apple", "aliases": "ISOALIAS"}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("seed item: %d", rec.Code)
	}

	// Tenant B sees empty collections everywhere.
	rec, body = tenantB.call(t, rbac.RoleAdmin, http.MethodGet, "/khata/outstanding", nil, "")
	if rec.Code != http.StatusOK || len(body["outstanding"].([]any)) != 0 {
		t.Fatalf("tenant B sees tenant A outstanding: %s", rec.Body.String())
	}
	rec, body = tenantB.call(t, rbac.RoleAdmin, http.MethodGet, "/vendors", nil, "")
	if rec.Code != http.StatusOK || len(body["vendors"].([]any)) != 0 {
		t.Fatalf("tenant B sees tenant A vendors: %s", rec.Body.String())
	}
	rec, body = tenantB.call(t, rbac.RoleAdmin, http.MethodGet, "/items?q=isoalias", nil, "")
	if rec.Code != http.StatusOK || len(body["items"].([]any)) != 0 {
		t.Fatalf("tenant B finds tenant A item by alias: %s", rec.Body.String())
	}

	// Direct object access by ID from the wrong tenant fails closed.
	rec, _ = tenantB.call(t, rbac.RoleAdmin, http.MethodGet, "/vendors/"+vendorID+"/khata", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("khata endpoint errored oddly: %d", rec.Code)
	}
	// The khata book of a foreign vendor must be empty with zero balance.
	rec, body = tenantB.call(t, rbac.RoleAdmin, http.MethodGet, "/vendors/"+vendorID+"/khata", nil, "")
	if len(body["entries"].([]any)) != 0 || body["balance"].(string) != "0" {
		t.Fatalf("tenant B reads tenant A khata: %s", rec.Body.String())
	}
	// Mutating a foreign vendor fails (not found in scope).
	rec, _ = tenantB.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors/"+vendorID+"/payments",
		map[string]any{"amount": "100", "mode": "cash"}, "")
	if rec.Code != http.StatusNotFound {
		t.Fatalf("tenant B paid tenant A vendor: %d", rec.Code)
	}
}
