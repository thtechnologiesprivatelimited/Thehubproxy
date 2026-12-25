package testsuites

// What has to be true before a van may leave.
//
// It used to be: an admin ticked every line in the office. Meanwhile the driver
// was scanning the same crates at the gate with the goods in his hands, and that
// scan gated nothing at all. Two checks on every line, and the one performed by
// the person actually holding the produce was the one that did not count. That
// is what "dispatch is complicated" meant.
//
// Now the gate scan is the check, and the office tick survives only as a stated
// exception for a barcode that cannot be read.

import (
	"net/http"
	"strings"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// TestScanningIsEnoughToSendATrip — the headline. Nobody touches the admin.
func TestScanningIsEnoughToSendATrip(t *testing.T) {
	e := newEnv(t)
	day := "2027-06-01"
	dispatchID, lineID, _, _ := e.confirmedDispatchDraft(t, day)

	// Unscanned, so it is held.
	rec, body := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/dispatches/"+dispatchID+"/confirm", nil, "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("an unscanned trip was confirmed: %d", rec.Code)
	}
	if msg, _ := body["error"].(string); !strings.Contains(msg, "scanned") {
		t.Errorf("refusal should say what is missing, got %q", msg)
	}

	// The driver scans at the gate — and that alone unblocks it.
	if rec, _ := e.call(t, rbac.RoleDriver, http.MethodPost, "/dispatch-lines/"+lineID+"/scan",
		map[string]any{"barcode": "BOX-1"}, ""); rec.Code != http.StatusOK && rec.Code != http.StatusCreated {
		t.Fatalf("gate scan: %d", rec.Code)
	}
	if rec, body := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/dispatches/"+dispatchID+"/confirm", nil, ""); rec.Code != http.StatusOK {
		t.Fatalf("a fully scanned trip was still refused: %d %v", rec.Code, body)
	}
}

// TestUnscannedLineNeedsAStatedReason. A torn label must not strand a van, but
// an exception nobody has to explain becomes the way the job is done.
func TestUnscannedLineNeedsAStatedReason(t *testing.T) {
	e := newEnv(t)
	dispatchID, lineID, _, _ := e.confirmedDispatchDraft(t, "2027-06-02")

	// No reason: refused, and told why.
	rec, body := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/dispatch-lines/"+lineID+"/verify",
		map[string]any{}, "")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("an unexplained override was accepted: %d", rec.Code)
	}
	if msg, _ := body["error"].(string); !strings.Contains(msg, "why") {
		t.Errorf("refusal should ask for the reason, got %q", msg)
	}

	// With one: allowed, and the trip may go.
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/dispatch-lines/"+lineID+"/verify",
		map[string]any{"reason": "barcode torn in the rain"}, ""); rec.Code != http.StatusOK {
		t.Fatalf("an explained override was refused: %d", rec.Code)
	}
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/dispatches/"+dispatchID+"/confirm", nil, ""); rec.Code != http.StatusOK {
		t.Fatalf("the trip was still blocked after the reason: %d", rec.Code)
	}

	// And the reason is readable afterwards — it is the whole point of asking.
	_, trip := e.call(t, rbac.RoleSupervisor, http.MethodGet, "/dispatches/"+dispatchID+"/trip", nil, "")
	found := false
	for _, raw := range trip["lines"].([]any) {
		l := raw.(map[string]any)
		if l["id"] == lineID {
			if r, _ := l["verifyReason"].(string); r != "barcode torn in the rain" {
				t.Errorf("the reason was not kept: %q", r)
			}
			found = true
		}
	}
	if !found {
		t.Error("line missing from the trip view")
	}
}

// TestOverridingAScannedLineIsRefused — clicking it on a normal line is a
// mistake, and recording a reason against a scanned line would be a lie.
func TestOverridingAScannedLineIsRefused(t *testing.T) {
	e := newEnv(t)
	_, lineID, _, _ := e.confirmedDispatchDraft(t, "2027-06-03")
	if rec, _ := e.call(t, rbac.RoleDriver, http.MethodPost, "/dispatch-lines/"+lineID+"/scan",
		map[string]any{"barcode": "BOX-9"}, ""); rec.Code != http.StatusOK && rec.Code != http.StatusCreated {
		t.Fatalf("gate scan: %d", rec.Code)
	}
	rec, body := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/dispatch-lines/"+lineID+"/verify",
		map[string]any{"reason": "unnecessary"}, "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("overriding a scanned line: got %d, want 409", rec.Code)
	}
	if msg, _ := body["error"].(string); !strings.Contains(msg, "already scanned") {
		t.Errorf("unhelpful message: %q", msg)
	}
}

/* ------------------------------------------------------------------ */
/* What the barcode itself is worth                                   */
/* ------------------------------------------------------------------ */

// The gate scan used to accept any text at all: "NOT-A-REAL-CODE-9999" against
// a line of avocados was recorded as a valid scan and unblocked the van. So the
// check proved that someone pressed a button at the gate, not that the right
// goods were on it — the one thing a gate scan exists to establish.
//
// The scan is now compared against the code the label was printed from. A
// mismatch is flagged rather than refused, because at the gate a torn or
// reprinted label is ordinary and stranding the van costs more than it saves.
func TestGateScanFlagsTheWrongBarcode(t *testing.T) {
	e := newEnv(t)
	dispatchID, lineID, _, _ := e.confirmedDispatchDraft(t, "2027-06-20")

	rec, body := e.call(t, rbac.RoleDriver, http.MethodPost, "/dispatch-lines/"+lineID+"/scan",
		map[string]any{"barcode": "SOME-OTHER-BOX"}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("a mismatched scan must still be recorded, got %d", rec.Code)
	}
	matched, ok := body["matched"].(bool)
	if !ok || matched {
		t.Errorf("scanning the wrong code reported matched=%v, want false", body["matched"])
	}
	// The gatekeeper has to be told what the box should have said, or the
	// warning is unactionable.
	if body["expected"] != "BLK-APL" {
		t.Errorf("expected code = %v, want BLK-APL", body["expected"])
	}
	// Flagged, not blocked: the trip can still go.
	if rec, b := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/dispatches/"+dispatchID+"/confirm", nil, ""); rec.Code != http.StatusOK {
		t.Fatalf("a flagged scan blocked the van: %d %v", rec.Code, b)
	}
}

func TestGateScanAcceptsTheRightBarcode(t *testing.T) {
	e := newEnv(t)
	_, lineID, _, _ := e.confirmedDispatchDraft(t, "2027-06-21")

	_, body := e.call(t, rbac.RoleDriver, http.MethodPost, "/dispatch-lines/"+lineID+"/scan",
		map[string]any{"barcode": "BLK-APL"}, "")
	if matched, _ := body["matched"].(bool); !matched {
		t.Errorf("the correct code reported matched=%v, want true", body["matched"])
	}
	if _, present := body["expected"]; present {
		t.Error("a matching scan should not nag about the expected code")
	}
}

// Scanners and hand-keying differ on case; a lowercase reading of the right
// code is the right box, and warning about it would train people to ignore the
// warning.
func TestGateScanIgnoresBarcodeCase(t *testing.T) {
	e := newEnv(t)
	_, lineID, _, _ := e.confirmedDispatchDraft(t, "2027-06-22")

	_, body := e.call(t, rbac.RoleDriver, http.MethodPost, "/dispatch-lines/"+lineID+"/scan",
		map[string]any{"barcode": "  blk-apl  "}, "")
	if matched, _ := body["matched"].(bool); !matched {
		t.Errorf("case/whitespace difference reported matched=%v, want true", body["matched"])
	}
}
