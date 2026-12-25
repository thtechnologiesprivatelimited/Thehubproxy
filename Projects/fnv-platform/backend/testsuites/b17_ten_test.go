package testsuites

// M17 TEN (test plan §4.17). TestChannelDisableBlocksImport closes the
// TC-TEN-04 "disable a channel takes effect" gap — a disabled channel stops
// accepting imports and re-enabling restores it. TestCrossTenantMediaDenied
// closes TC-TEN-06 — a tenant cannot read another tenant's media by id.
// TestTenantUsageReport closes the TC-TEN-07 per-tenant usage endpoint.

import (
	"net/http"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

func TestChannelDisableBlocksImport(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)
	day := "2026-11-03"
	rows := [][]any{indentHeader, {"JBP-88", "BLK-APL", "Apple", 100, "kg", 40}}

	// Disable the channel; its imports must stop (enforced by ind.loadChannel,
	// which resolves the source channel only when status = 'active').
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch, "/channels/"+blinkit,
		map[string]any{"status": "inactive"}, ""); rec.Code != http.StatusOK {
		t.Fatalf("disable channel: %d", rec.Code)
	}
	if rec, _ := e.importIndent(t, blinkit, day, "", false, rows); rec.Code != http.StatusNotFound {
		t.Fatalf("import to a disabled channel: %d, want 404", rec.Code)
	}

	// Re-enable; the same import now succeeds — the toggle is reversible.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch, "/channels/"+blinkit,
		map[string]any{"status": "active"}, ""); rec.Code != http.StatusOK {
		t.Fatalf("re-enable channel: %d", rec.Code)
	}
	if rec, _ := e.importIndent(t, blinkit, day, "", false, rows); rec.Code != http.StatusCreated {
		t.Fatalf("import after re-enable: %d, want 201", rec.Code)
	}

	// An unknown status value is rejected.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch, "/channels/"+blinkit,
		map[string]any{"status": "paused"}, ""); rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid status: %d, want 400", rec.Code)
	}
}

func TestCrossTenantMediaDenied(t *testing.T) {
	tenantA := newEnv(t)
	tenantB := newEnv(t)

	// Tenant B uploads a wastage video; the storage key lives under B's prefix.
	mediaID := tenantB.uploadMedia(t, rbac.RoleAdmin, "wastage_video", []byte("tenant-b-evidence"))

	// B reads its own asset.
	if rec, _ := tenantB.call(t, rbac.RoleAdmin, http.MethodGet, "/media/"+mediaID, nil, ""); rec.Code != http.StatusOK {
		t.Fatalf("tenant B reads own media: %d, want 200", rec.Code)
	}
	// A cannot read B's asset by id — the scope check fails closed (FR-TEN-06).
	if rec, _ := tenantA.call(t, rbac.RoleAdmin, http.MethodGet, "/media/"+mediaID, nil, ""); rec.Code != http.StatusNotFound {
		t.Fatalf("tenant A read tenant B media: %d, want 404", rec.Code)
	}
}

func TestTenantUsageReport(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)

	toInt := func(v any) int64 { return int64(v.(float64)) }

	_, base := e.call(t, rbac.RoleAdmin, http.MethodGet, "/tenant/usage", nil, "")
	baseDocs := toInt(base["documentsToday"])
	baseFiles := toInt(base["storageFiles"])
	baseBytes := toInt(base["storageBytes"])

	// One indent today + two media files of known size.
	if rec, _ := e.importIndent(t, blinkit, "2026-11-04", "", false,
		[][]any{indentHeader, {"JBP-88", "BLK-APL", "Apple", 100, "kg", 40}}); rec.Code != http.StatusCreated {
		t.Fatalf("seed indent: %d", rec.Code)
	}
	e.uploadMedia(t, rbac.RoleAdmin, "wastage_video", make([]byte, 100))
	e.uploadMedia(t, rbac.RoleAdmin, "photo", make([]byte, 200))

	_, u := e.call(t, rbac.RoleAdmin, http.MethodGet, "/tenant/usage", nil, "")
	if got := toInt(u["documentsToday"]); got != baseDocs+1 {
		t.Errorf("documentsToday = %d, want %d", got, baseDocs+1)
	}
	if got := toInt(u["storageFiles"]); got != baseFiles+2 {
		t.Errorf("storageFiles = %d, want %d", got, baseFiles+2)
	}
	if got := toInt(u["storageBytes"]); got != baseBytes+300 {
		t.Errorf("storageBytes = %d, want %d (100 + 200)", got, baseBytes+300)
	}
	// One user per core role, counted from the matrix rather than hardcoded:
	// adding a role (Gatekeeper, migration 0037) otherwise reds this test for a
	// reason that has nothing to do with tenant usage.
	if got, want := toInt(u["users"]), int64(len(rbac.CoreRoles())); got != want {
		t.Errorf("users = %d, want %d (one per core role)", got, want)
	}

	// FR-TEN-07: the usage report is Admin-only (TEN=none for Supervisor).
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodGet, "/tenant/usage", nil, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("supervisor read usage: %d, want 403", rec.Code)
	}
}
