package testsuites

// Re-grading produce that changed after it was graded.
//
// Grade A that sits two days and becomes Grade B had no representation at all:
// the only route was two unrelated stock adjustments that happened to cancel
// out, with no link, no evidence and no reference to the batch.

import (
	"net/http"
	"strings"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// gradedInto stocks in, gates, and grades qty entirely into grade A.
func (e *env) gradedIntoA(t *testing.T, itemID, day, qty string) {
	t.Helper()
	_, vBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Regrade Mandi " + day, "type": "mandi", "phone": "95556" + day[8:]}, "")
	lineID := e.buyFrom(t, day, vBody["id"].(string), itemID, qty, "", "30")
	if code, resp := e.gateReceive(t, lineID, map[string]string{"receivedQty": qty}); code != http.StatusCreated {
		t.Fatalf("gate: %d %v", code, resp)
	}
	var stockInID string
	_, sb := e.call(t, rbac.RoleAdmin, http.MethodGet, "/stock-ins?date="+day, nil, "")
	for _, s := range sb["stockIns"].([]any) {
		m := s.(map[string]any)
		if m["itemId"] == itemID {
			stockInID = m["id"].(string)
		}
	}
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/gradings", map[string]any{
		"stockInId": stockInID, "gradeA": qty, "gradeB": "0", "reject": "0",
	}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("grading failed")
	}
}

// gradeBalance reads one grade's live balance off the stock screen.
func (e *env) gradeBalance(t *testing.T, itemID, grade string) string {
	t.Helper()
	_, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/stock/current", nil, "")
	for _, s := range body["stock"].([]any) {
		m := s.(map[string]any)
		if m["itemId"] != itemID {
			continue
		}
		byGrade, _ := m["byGrade"].(map[string]any)
		if v, ok := byGrade[grade].(string); ok {
			return v
		}
		return "0"
	}
	return "0"
}

// TestRegradeMovesStockBetweenGrades — the feature.
func TestRegradeMovesStockBetweenGrades(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)
	e.gradedIntoA(t, appleID, "2027-08-01", "100")

	if got := e.gradeBalance(t, appleID, "A"); got != "100" {
		t.Fatalf("grade A = %q, want 100 before re-grading", got)
	}

	rec, body := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/stock/regrade", map[string]any{
		"itemId": appleID, "fromGrade": "A", "toGrade": "B", "qty": "30",
		"reason": "two days in the bay, softening",
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("re-grade: %d %s", rec.Code, rec.Body.String())
	}
	if got := body["qty"]; got != "30" {
		t.Errorf("qty = %v, want 30", got)
	}

	// Both sides moved, and the total is unchanged: nothing was created or lost.
	if got := e.gradeBalance(t, appleID, "A"); got != "70" {
		t.Errorf("grade A = %q, want 70", got)
	}
	if got := e.gradeBalance(t, appleID, "B"); got != "30" {
		t.Errorf("grade B = %q, want 30", got)
	}

	// The trail: who, what and why.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/stock/regrades?itemId="+appleID, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("regrade list: %d", rec.Code)
	}
	rows := body["regrades"].([]any)
	if len(rows) != 1 {
		t.Fatalf("want 1 re-grade recorded, got %d", len(rows))
	}
	r := rows[0].(map[string]any)
	if r["fromGrade"] != "A" || r["toGrade"] != "B" || r["qty"] != "30" {
		t.Errorf("re-grade row is wrong: %v", r)
	}
	if !strings.Contains(r["reason"].(string), "softening") {
		t.Errorf("the reason must survive, got %v", r["reason"])
	}
}

// TestRegradeToWasteLeavesStockEntirely. Produce that rots all the way out goes
// the same way grading's reject does — off the ledger, into wastage.
func TestRegradeToWasteLeavesStockEntirely(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)
	e.gradedIntoA(t, appleID, "2027-08-02", "50")

	rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/stock/regrade", map[string]any{
		"itemId": appleID, "fromGrade": "A", "toGrade": "reject", "qty": "20",
		"reason": "mould through the crate",
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("re-grade to waste: %d %s", rec.Code, rec.Body.String())
	}
	if got := e.gradeBalance(t, appleID, "A"); got != "30" {
		t.Errorf("grade A = %q, want 30", got)
	}
	// It did not reappear anywhere else.
	if got := e.gradeBalance(t, appleID, "B"); got != "0" {
		t.Errorf("waste turned into grade B: %q", got)
	}
}

// TestRegradeCannotMoveStockThatIsNotThere.
func TestRegradeCannotMoveStockThatIsNotThere(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)
	e.gradedIntoA(t, appleID, "2027-08-03", "40")

	rec, body := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/stock/regrade", map[string]any{
		"itemId": appleID, "fromGrade": "A", "toGrade": "B", "qty": "60",
		"reason": "wishful thinking",
	}, "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("re-grading more than exists must be refused, got %d %s", rec.Code, rec.Body.String())
	}
	if msg, _ := body["error"].(string); !strings.Contains(msg, "40") {
		t.Errorf("the refusal should say how much there actually is, got %q", msg)
	}
	if got := e.gradeBalance(t, appleID, "A"); got != "40" {
		t.Errorf("a refused re-grade moved stock anyway: %q", got)
	}
}

// TestRegradeRequiresAReason. Same rule as the audited stock adjustment: a
// movement with no "why" is indistinguishable from a mistake later.
func TestRegradeRequiresAReason(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)
	e.gradedIntoA(t, appleID, "2027-08-04", "40")

	rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/stock/regrade", map[string]any{
		"itemId": appleID, "fromGrade": "A", "toGrade": "B", "qty": "10", "reason": "   ",
	}, "")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("a re-grade with no reason must be refused, got %d", rec.Code)
	}
}

// TestRegradeToTheSameGradeIsNotAMovement.
func TestRegradeToTheSameGradeIsNotAMovement(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)

	rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/stock/regrade", map[string]any{
		"itemId": appleID, "fromGrade": "A", "toGrade": "A", "qty": "10", "reason": "nothing",
	}, "")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("A to A must be refused, got %d", rec.Code)
	}
}
