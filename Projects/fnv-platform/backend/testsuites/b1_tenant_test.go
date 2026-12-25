// B1 tenant branding/config suite (M17, FR-TEN-02/04): GET returns
// default-filled values, PUT persists and round-trips, a second tenant cannot
// read or write the first's settings (RLS + tenant predicate), and a role
// without TEN permission is denied. Runs against the real non-superuser test
// database so RLS is exercised.
package testsuites

import (
	"net/http"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenantcfg"
)

func TestTenantBrandingDefaultsAndRoundTrip(t *testing.T) {
	e := newEnv(t)

	// GET on a fresh tenant returns the brand-colour default and no business
	// name yet.
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/tenant/branding", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET branding: %d %s", rec.Code, rec.Body.String())
	}
	b := body["branding"].(map[string]any)
	if b["primary_color"] != tenantcfg.DefaultPrimaryColor {
		t.Fatalf("default primary_color = %v, want %s", b["primary_color"], tenantcfg.DefaultPrimaryColor)
	}

	// PUT a full identity payload.
	payload := map[string]any{
		"business_name":   "Nilgiri Fresh",
		"legal_name":      "Nilgiri Fresh Pvt Ltd",
		"gstin":           "23ABCDE1234F1Z5",
		"primary_color":   "#123456",
		"logo_asset_id":   "https://cdn.example.com/logo.png",
		"address_line1":   "12 Mandi Road",
		"city":            "Jabalpur",
		"state":           "Madhya Pradesh",
		"state_code":      "23",
		"pincode":         "482001",
		"invoice_footer":  "Thank you for your business",
		"invoice_terms":   "Payment due in 15 days",
		"bank_name":       "HDFC Bank",
		"bank_account_no": "50200012345678",
		"bank_ifsc":       "HDFC0001234",
		"label_footer":    "Nilgiri Fresh · FSSAI 12345",
	}
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPut, "/tenant/branding", payload, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT branding: %d %s", rec.Code, rec.Body.String())
	}
	b = body["branding"].(map[string]any)
	if b["gstin"] != "23ABCDE1234F1Z5" || b["primary_color"] != "#123456" {
		t.Fatalf("PUT response did not echo saved branding: %v", b)
	}

	// GET again round-trips the persisted values.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/tenant/branding", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET branding after PUT: %d", rec.Code)
	}
	b = body["branding"].(map[string]any)
	if b["business_name"] != "Nilgiri Fresh" || b["bank_ifsc"] != "HDFC0001234" ||
		b["label_footer"] != "Nilgiri Fresh · FSSAI 12345" {
		t.Fatalf("branding did not persist: %v", b)
	}
}

func TestTenantBrandingRequiresBusinessName(t *testing.T) {
	e := newEnv(t)
	rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPut, "/tenant/branding",
		map[string]any{"legal_name": "Only Legal"}, "")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("PUT branding without business_name: %d, want 400", rec.Code)
	}
}

func TestTenantConfigDefaultsAndRoundTrip(t *testing.T) {
	e := newEnv(t)

	// Defaults on a fresh tenant: additive formula, wastage 30, rtv 7.
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/tenant/config", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET config: %d %s", rec.Code, rec.Body.String())
	}
	c := body["config"].(map[string]any)
	if c["purchase_formula"] != "additive" {
		t.Fatalf("default purchase_formula = %v, want additive", c["purchase_formula"])
	}
	if c["wastage_window_days"].(float64) != 30 || c["rtv_window_days"].(float64) != 7 {
		t.Fatalf("config defaults wrong: %v", c)
	}

	// PUT operational knobs.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPut, "/tenant/config", map[string]any{
		"wastage_window_days": 45,
		"rtv_window_days":     10,
		"default_buffer_pct":  "5",
		"purchase_formula":    "yield",
		"invoice_series":      "NF",
	}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT config: %d %s", rec.Code, rec.Body.String())
	}
	c = body["config"].(map[string]any)
	if c["purchase_formula"] != "yield" || c["wastage_window_days"].(float64) != 45 {
		t.Fatalf("PUT config did not echo: %v", c)
	}

	// Round-trip via GET.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/tenant/config", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET config after PUT: %d", rec.Code)
	}
	c = body["config"].(map[string]any)
	if c["invoice_series"] != "NF" || c["rtv_window_days"].(float64) != 10 ||
		c["default_buffer_pct"] != "5" {
		t.Fatalf("config did not persist: %v", c)
	}
}

func TestTenantConfigRejectsUnknownFormula(t *testing.T) {
	e := newEnv(t)
	rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPut, "/tenant/config",
		map[string]any{"purchase_formula": "magic"}, "")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("PUT config with bad formula: %d, want 400", rec.Code)
	}
}

// TestTenantSettingsIsolation proves tenant B cannot read or write tenant A's
// branding/config: two independent envs are separate tenants, and each only
// ever sees its own row (RLS + the tenant predicate in tenantcfg).
func TestTenantSettingsIsolation(t *testing.T) {
	a := newEnv(t)
	b := newEnv(t)

	// A saves a distinctive business name.
	rec, _ := a.call(t, rbac.RoleAdmin, http.MethodPut, "/tenant/branding",
		map[string]any{"business_name": "Alpha Traders", "gstin": "23AAAAA1111A1Z1"}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("A PUT branding: %d", rec.Code)
	}

	// B reads its own branding: must NOT see Alpha Traders.
	rec, body := b.call(t, rbac.RoleAdmin, http.MethodGet, "/tenant/branding", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("B GET branding: %d", rec.Code)
	}
	bb := body["branding"].(map[string]any)
	if bb["business_name"] == "Alpha Traders" || bb["gstin"] == "23AAAAA1111A1Z1" {
		t.Fatalf("tenant B leaked tenant A branding: %v", bb)
	}

	// B writes its own branding; A must remain unchanged.
	rec, _ = b.call(t, rbac.RoleAdmin, http.MethodPut, "/tenant/branding",
		map[string]any{"business_name": "Beta Foods"}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("B PUT branding: %d", rec.Code)
	}
	rec, body = a.call(t, rbac.RoleAdmin, http.MethodGet, "/tenant/branding", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("A GET branding after B write: %d", rec.Code)
	}
	ab := body["branding"].(map[string]any)
	if ab["business_name"] != "Alpha Traders" {
		t.Fatalf("tenant A branding was clobbered by tenant B: %v", ab)
	}
}

// TestTenantSettingsRBAC: Supervisor has TEN:none, so every tenant route is
// forbidden; Admin has TEN:full and passes.
func TestTenantSettingsRBAC(t *testing.T) {
	e := newEnv(t)

	for _, tc := range []struct {
		method, path string
	}{
		{http.MethodGet, "/tenant/branding"},
		{http.MethodPut, "/tenant/branding"},
		{http.MethodGet, "/tenant/config"},
		{http.MethodPut, "/tenant/config"},
	} {
		rec, _ := e.call(t, rbac.RoleSupervisor, tc.method, tc.path,
			map[string]any{"business_name": "x"}, "")
		if rec.Code != http.StatusForbidden {
			t.Fatalf("%s %s as Supervisor: %d, want 403", tc.method, tc.path, rec.Code)
		}
	}

	// Read is allowed for Admin (sanity that the routes themselves work).
	rec, _ := e.call(t, rbac.RoleAdmin, http.MethodGet, "/tenant/config", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("Admin GET config: %d, want 200", rec.Code)
	}
}
