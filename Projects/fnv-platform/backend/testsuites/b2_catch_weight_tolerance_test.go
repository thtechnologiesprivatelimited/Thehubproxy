package testsuites

// Catch weight tells the packing screen to flag a pack whose weight strays from
// what that pack should weigh. The tolerance is how far "strays" is, and it was
// optional — a NULL read back as zero, making the test
//
//	|actual − nominal| > nominal × 0
//
// true unless a fresh avocado hits its nominal weight to the gram. So turning
// catch weight on without a tolerance warned on EVERY pack, which is worse than
// no check: the floor learns to dismiss it, and takes the real warnings with it.
//
// Found because the avocado had per-channel pack weights configured and catch
// weight off, so the whole feature was dormant and one checkbox away from
// crying wolf.

import (
	"net/http"
	"strings"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

func TestCatchWeightNeedsAToleranceOnCreate(t *testing.T) {
	e := newEnv(t)

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "CW-1", "nameEn": "Avocado", "baseUom": "piece",
		"catchWeight": true, "nominalPackWeight": "0.175",
	}, "")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("catch weight with no tolerance was accepted: %d", rec.Code)
	}
	// The refusal has to say what to type, not just that something is wrong.
	if msg, _ := body["error"].(string); !strings.Contains(strings.ToLower(msg), "tolerance") {
		t.Errorf("refusal should name the tolerance, got %q", msg)
	}
}

func TestCatchWeightWithAToleranceIsAccepted(t *testing.T) {
	e := newEnv(t)

	if rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "CW-2", "nameEn": "Avocado Two", "baseUom": "piece",
		"catchWeight": true, "nominalPackWeight": "0.175", "weightVariancePct": "15",
	}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("a properly configured catch-weight item was refused: %d %v", rec.Code, body)
	}
}

// The flag and the tolerance arrive in different requests, so only the item's
// final state can be judged — turning catch weight on tomorrow, on an item whose
// tolerance was never set, is the same mistake as creating it that way.
func TestCatchWeightCannotBeSwitchedOnLaterWithoutATolerance(t *testing.T) {
	e := newEnv(t)

	_, created := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "CW-3", "nameEn": "Avocado Three", "baseUom": "piece",
	}, "")
	id, _ := created["id"].(string)
	if id == "" {
		t.Fatal("no item id returned")
	}

	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch, "/items/"+id,
		map[string]any{"catchWeight": true}, ""); rec.Code != http.StatusBadRequest {
		t.Fatalf("catch weight was switched on with no tolerance: %d", rec.Code)
	}

	// And the refusal must not have half-applied: the flag stays off.
	_, after := e.call(t, rbac.RoleAdmin, http.MethodGet, "/items/"+id, nil, "")
	if on, _ := after["catchWeight"].(bool); on {
		t.Error("the patch was refused but catch weight was left on — not rolled back")
	}
}

// The mirror case: clearing the tolerance on an item that already has catch
// weight on would re-open the same hole from the other side.
func TestClearingTheToleranceOnACatchWeightItemIsRefused(t *testing.T) {
	e := newEnv(t)

	_, created := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "CW-4", "nameEn": "Avocado Four", "baseUom": "piece",
		"catchWeight": true, "nominalPackWeight": "0.175", "weightVariancePct": "15",
	}, "")
	id, _ := created["id"].(string)

	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch, "/items/"+id,
		map[string]any{"weightVariancePct": nil}, ""); rec.Code != http.StatusBadRequest {
		t.Fatalf("the tolerance was cleared out from under catch weight: %d", rec.Code)
	}
}

// Nothing above may make the ordinary item harder to save.
func TestPlainItemIsUnaffectedByTheCatchWeightRule(t *testing.T) {
	e := newEnv(t)

	if rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "CW-5", "nameEn": "Onion Plain", "baseUom": "kg",
	}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("a normal item was refused: %d %v", rec.Code, body)
	}
}
