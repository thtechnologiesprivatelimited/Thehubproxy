package testsuites

// Releasing payment for goods bought on khata.
//
// The client's rule: cash at the mandi is settled there, but money on credit
// leaves only after somebody has seen the goods. Half of that was already true
// — a vendor is credited at the GATE, not at the purchase — and these tests
// hold the other half: the amount comes from what arrived, and an open argument
// about a delivery blocks the payment for it.

import (
	"net/http"
	"strings"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// TestPaymentIsReleasedForWhatArrived — a buyer recording 100 and a gatekeeper
// counting 90 must produce a payment of 90.
func TestPaymentIsReleasedForWhatArrived(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)
	day := "2027-07-01"

	_, vBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Khata Mandi", "type": "mandi", "phone": "9555570001"}, "")
	vendorID := vBody["id"].(string)
	lineID := e.buyFrom(t, day, vendorID, appleID, "100", "", "30")

	// Nothing has arrived, so there is nothing to pay for.
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/payables?date="+day, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("payables: %d %s", rec.Code, rec.Body.String())
	}
	if rows := body["payables"].([]any); len(rows) != 0 {
		t.Fatalf("an unreceived purchase is an order, not a payable: %d rows", len(rows))
	}

	if code, resp := e.gateReceive(t, lineID, map[string]string{"receivedQty": "90"}); code != http.StatusCreated {
		t.Fatalf("gate pass: %d %v", code, resp)
	}
	// The gate raised a shortage ticket, which blocks payment until decided.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/payables?date="+day, nil, "")
	rows := body["payables"].([]any)
	if len(rows) != 1 {
		t.Fatalf("want 1 payable, got %d", len(rows))
	}
	p := rows[0].(map[string]any)
	if p["releasable"] != false {
		t.Error("a delivery with an open problem must not be releasable")
	}
	if got, _ := p["blockedBecause"].(string); !strings.Contains(got, "problem") {
		t.Errorf("the screen needs to say why, got %q", got)
	}
	// 90 x 30 — what arrived, not the 3000 that was claimed.
	if got := p["receivedValue"]; got != "2700" {
		t.Errorf("received value = %v, want 2700 (90 x 30)", got)
	}

	// Releasing while it is open is refused.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/purchases/"+p["purchaseId"].(string)+"/release-payment",
		map[string]any{"mode": "bank"}, "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("release with an open ticket must be refused, got %d %s", rec.Code, rec.Body.String())
	}

	// Decide it, then release.
	_, tk := e.call(t, rbac.RoleAdmin, http.MethodGet, "/goods-in-tickets?status=open", nil, "")
	ticketID := tk["tickets"].([]any)[0].(map[string]any)["id"].(string)
	e.call(t, rbac.RoleAdmin, http.MethodPost, "/goods-in-tickets/"+ticketID+"/decide",
		map[string]any{"decision": "accept_shortage"}, "")

	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/purchases/"+p["purchaseId"].(string)+"/release-payment",
		map[string]any{"mode": "bank", "reference": "NEFT-1"}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("release: %d %s", rec.Code, rec.Body.String())
	}
	if got := body["amount"]; got != "2700" {
		t.Errorf("released %v, want 2700 — paying the claim is the hole the gate closes", got)
	}

	// The khata is square.
	_, kb := e.call(t, rbac.RoleAdmin, http.MethodGet, "/vendors/"+vendorID+"/khata", nil, "")
	if got := kb["balance"].(string); got != "0" {
		t.Errorf("khata after release = %q, want 0", got)
	}

	// And it cannot be paid twice.
	rec, _ = e.call(t, rbac.RoleAdmin, http.MethodPost, "/purchases/"+p["purchaseId"].(string)+"/release-payment",
		map[string]any{"mode": "bank"}, "")
	if rec.Code != http.StatusConflict {
		t.Errorf("a settled purchase must not be paid again, got %d", rec.Code)
	}
}

// TestOnlyAdminReleasesPayment. A Supervisor may watch the queue — they need to
// know what is owed — but the money is the Admin's to release.
func TestOnlyAdminReleasesPayment(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)
	day := "2027-07-02"

	_, vBody := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Perm Mandi", "type": "mandi", "phone": "9555570002"}, "")
	lineID := e.buyFrom(t, day, vBody["id"].(string), appleID, "50", "", "30")
	e.gateReceive(t, lineID, map[string]string{"receivedQty": "50"})

	rec, body := e.call(t, rbac.RoleSupervisor, http.MethodGet, "/payables?date="+day, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("a supervisor must be able to see what is owed: %d", rec.Code)
	}
	purchaseID := body["payables"].([]any)[0].(map[string]any)["purchaseId"].(string)

	rec, _ = e.call(t, rbac.RoleSupervisor, http.MethodPost, "/purchases/"+purchaseID+"/release-payment",
		map[string]any{"mode": "cash"}, "")
	if rec.Code != http.StatusForbidden {
		t.Fatalf("a supervisor must not release payment, got %d", rec.Code)
	}
}
