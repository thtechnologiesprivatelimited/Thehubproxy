package testsuites

import (
	"net/http"
	"strconv"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// TestItemCrateConversionSync locks in FR-ITM-03's "downstream consistent"
// guarantee: uom_conversions is the source of truth for an item's units, and
// the legacy crate_kg column (still read by purchase-list crate rounding) is
// kept in lockstep with uom_conversions["crate"] on both create and patch.
func TestItemCrateConversionSync(t *testing.T) {
	e := newEnv(t)

	find := func(id string) map[string]any {
		t.Helper()
		rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/items?includeInactive=1", nil, "")
		if rec.Code != http.StatusOK {
			t.Fatalf("list: %d", rec.Code)
		}
		for _, it := range body["items"].([]any) {
			m := it.(map[string]any)
			if m["id"] == id {
				return m
			}
		}
		t.Fatalf("item %s not in list", id)
		return nil
	}
	crateKg := func(m map[string]any) (float64, bool) {
		s, ok := m["crateKg"].(string)
		if !ok {
			return 0, false
		}
		f, _ := strconv.ParseFloat(s, 64)
		return f, true
	}

	// 1) Create with only the compact Crate kg → the map is seeded with a crate
	//    factor and crate_kg agrees with it.
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "CNV", "nameEn": "Conversion test", "crateKg": "20",
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create: %d %s", rec.Code, rec.Body.String())
	}
	id := body["id"].(string)

	it := find(id)
	conv, _ := it["uomConversions"].(map[string]any)
	if conv == nil || conv["crate"] != float64(20) {
		t.Fatalf("create seeded map = %v, want crate=20", it["uomConversions"])
	}
	if ck, ok := crateKg(it); !ok || ck != 20 {
		t.Fatalf("create crateKg = %v, want 20", it["crateKg"])
	}

	// 2) Patch the map: bump crate and add a non-crate pack factor. crate_kg
	//    follows the map's crate; the pack number round-trips as a JSON number.
	rec, _ = e.call(t, rbac.RoleAdmin, http.MethodPatch, "/items/"+id, map[string]any{
		"uomConversions": map[string]any{"crate": 25, "pack": 0.5},
	}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("patch: %d %s", rec.Code, rec.Body.String())
	}
	it = find(id)
	conv = it["uomConversions"].(map[string]any)
	if conv["crate"] != float64(25) || conv["pack"] != float64(0.5) {
		t.Fatalf("patched map = %v, want crate=25 pack=0.5", it["uomConversions"])
	}
	if ck, ok := crateKg(it); !ok || ck != 25 {
		t.Fatalf("patched crateKg = %v, want 25 (synced from map)", it["crateKg"])
	}

	// 3) Remove crate from the map → crate_kg clears to null.
	rec, _ = e.call(t, rbac.RoleAdmin, http.MethodPatch, "/items/"+id, map[string]any{
		"uomConversions": map[string]any{"pack": 0.5},
	}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("patch2: %d %s", rec.Code, rec.Body.String())
	}
	it = find(id)
	if it["crateKg"] != nil {
		t.Fatalf("crateKg after removing crate = %v, want null", it["crateKg"])
	}
}

// TestItemCreateEmptyBufferDefaults checks TC-ITM-05: the admin create form
// sends bufferPct:"" for an untouched buffer; creation must succeed (not error
// on ”::numeric) and must leave the buffer UNSET rather than pinning it to 0.
//
// The distinction is the point of ADR 0007's tenant default: NULL means "use
// whatever the tenant buys extra", 0 means "this item deliberately gets none".
// Defaulting a blank form field to 0 would silently opt every new item out of
// the buy-extra rule.
func TestItemCreateEmptyBufferInheritsTheTenantDefault(t *testing.T) {
	e := newEnv(t)
	find := func(id string) map[string]any {
		t.Helper()
		_, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/items?includeInactive=1", nil, "")
		for _, it := range body["items"].([]any) {
			if m := it.(map[string]any); m["id"] == id {
				return m
			}
		}
		t.Fatal("created item not found")
		return nil
	}

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "DFL", "nameEn": "Defaults", "bufferPct": "",
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create with empty bufferPct: %d %s", rec.Code, rec.Body.String())
	}
	if got := find(body["id"].(string))["bufferPct"]; got != nil {
		t.Errorf("blank buffer stored as %v, want null (inherit the tenant default)", got)
	}

	// An explicit zero is a decision and must survive as one.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "DFL0", "nameEn": "Deliberately None", "bufferPct": "0",
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create with bufferPct 0: %d %s", rec.Code, rec.Body.String())
	}
	got := find(body["id"].(string))["bufferPct"]
	if got == nil {
		t.Fatal("an explicit 0 buffer was stored as null; it must stay a deliberate zero")
	}
	if bp, _ := strconv.ParseFloat(got.(string), 64); bp != 0 {
		t.Errorf("bufferPct = %v, want 0", got)
	}
}

// TestItemPatchClearNumeric: clearing a numeric field from the detail form
// sends "" — every optional numeric becomes NULL, including buffer_pct, which
// is how an item that was tuned goes back to inheriting the tenant default.
// Pinning it to 0 on clear would make the field impossible to un-set.
func TestItemPatchClearNumeric(t *testing.T) {
	e := newEnv(t)
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "CLR", "nameEn": "Clearable", "bufferPct": "5", "rateBandMin": "10",
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create: %d %s", rec.Code, rec.Body.String())
	}
	id := body["id"].(string)
	rec, _ = e.call(t, rbac.RoleAdmin, http.MethodPatch, "/items/"+id, map[string]any{
		"rateBandMin": "", "bufferPct": "",
	}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("patch clear: %d %s", rec.Code, rec.Body.String())
	}
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/items?includeInactive=1", nil, "")
	for _, it := range body["items"].([]any) {
		m := it.(map[string]any)
		if m["id"] == id {
			if m["rateBandMin"] != nil {
				t.Fatalf("rateBandMin = %v, want null", m["rateBandMin"])
			}
			if m["bufferPct"] != nil {
				t.Fatalf("bufferPct = %v, want null (back to the tenant default)", m["bufferPct"])
			}
			return
		}
	}
	t.Fatal("item not found")
}

// TestItemAuditTrail covers TC-ITM-12: an item's audited edits are readable
// per-item with before/after values.
func TestItemAuditTrail(t *testing.T) {
	e := newEnv(t)
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "AUD", "nameEn": "Audited", "bufferPct": "5",
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create: %d %s", rec.Code, rec.Body.String())
	}
	id := body["id"].(string)
	rec, _ = e.call(t, rbac.RoleAdmin, http.MethodPatch, "/items/"+id, map[string]any{"bufferPct": "8"}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("patch: %d", rec.Code)
	}
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/items/"+id+"/audit", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("audit: %d %s", rec.Code, rec.Body.String())
	}
	entries := body["entries"].([]any)
	if len(entries) < 1 {
		t.Fatalf("audit entries = %d, want >= 1", len(entries))
	}
	first := entries[0].(map[string]any)
	if first["action"] != "item.updated" {
		t.Fatalf("action = %v, want item.updated", first["action"])
	}
	before := first["before"].(map[string]any)
	after := first["after"].(map[string]any)
	if before["bufferPct"] == after["bufferPct"] {
		t.Fatalf("buffer before/after both %v, expected a change", before["bufferPct"])
	}
}

// TestItemVendorFilter covers TC-ITM-08: the ?vendor= filter runs (valid SQL)
// and returns only items purchased from that vendor in the window (none here).
func TestItemVendorFilter(t *testing.T) {
	e := newEnv(t)
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors", map[string]any{
		"name": "Test Vendor", "type": "mandi",
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("vendor create: %d %s", rec.Code, rec.Body.String())
	}
	vendorID := body["id"].(string)
	e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{"productCode": "VF", "nameEn": "Vfilter"}, "")
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/items?vendor="+vendorID, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("vendor filter: %d %s", rec.Code, rec.Body.String())
	}
	if n := len(body["items"].([]any)); n != 0 {
		t.Fatalf("items with no stock-in from vendor = %d, want 0", n)
	}
}
