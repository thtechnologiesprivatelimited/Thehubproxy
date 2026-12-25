package testsuites

import (
	"net/http"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// TestListGradingsForDay covers the web monitoring view GET /gradings?date=:
// the day's grading records with the A/B/reject split, yield %, video flag and
// status, gated GRD Read (a Packer has no GRD access).
func TestListGradingsForDay(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)
	day := "2026-11-10"

	_, vBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Grd Vendor", "type": "mandi", "phone": "9555551200"}, "")
	siID := e.stockInConfirm(t, appleID, vBody["id"].(string), day, "100", "30")

	videoID := e.uploadMedia(t, rbac.RoleSupervisor, "wastage_video", []byte("grdvid"))
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/gradings", map[string]any{
		"stockInId": siID, "gradeA": "80", "gradeB": "10", "reject": "10", "videoMediaId": videoID,
	}, ""); rec.Code != http.StatusCreated {
		t.Fatal("grading failed")
	}

	rec, body := e.call(t, rbac.RoleSupervisor, http.MethodGet, "/gradings?date="+day, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("list gradings: %d %s", rec.Code, rec.Body.String())
	}
	gradings := body["gradings"].([]any)
	if len(gradings) != 1 {
		t.Fatalf("want 1 grading, got %d", len(gradings))
	}
	g := gradings[0].(map[string]any)
	if g["gradeA"] != "80" || g["gradeB"] != "10" || g["reject"] != "10" {
		t.Fatalf("grades = %v", g)
	}
	if g["yieldPct"] != "90" { // (80 + 10) / 100 × 100
		t.Fatalf("yield = %v, want 90", g["yieldPct"])
	}
	if g["hasVideo"] != true {
		t.Fatalf("hasVideo = %v", g["hasVideo"])
	}
	if g["status"] != "active" {
		t.Fatalf("status = %v, want active", g["status"])
	}

	// Empty day returns an empty list, not an error.
	if rec, body := e.call(t, rbac.RoleSupervisor, http.MethodGet, "/gradings?date=2026-11-11", nil, ""); rec.Code != http.StatusOK || len(body["gradings"].([]any)) != 0 {
		t.Fatalf("empty day: %d %s", rec.Code, rec.Body.String())
	}

	// GRD Read gates it: a Packer (no GRD in the §4.2 matrix) is refused.
	if rec, _ := e.call(t, rbac.RolePacker, http.MethodGet, "/gradings?date="+day, nil, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("packer read gradings: %d, want 403", rec.Code)
	}
}
