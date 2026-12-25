package testsuites

// Developer request #6: nothing enters stock that nobody counted.
//
// The client's words for what this stops: "a buyer recording the full list
// while buying less". Every assertion below maps to one of the four acceptance
// criteria — stock-in cannot complete without the gate; the gate-keeper can
// attach a photo; a mismatch is flagged to the Admin; the proof is Admin-only.

import (
	"bytes"
	"context"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/platform/idem"
	"github.com/netsphere/fnv-platform/backend/internal/platform/pgtest"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

// gateWithPhoto puts a receipt through the gate WITH a proof image attached.
func (e *env) gateWithPhoto(t *testing.T, role, stockInID, verifiedQty, note string) (int, map[string]any) {
	t.Helper()
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	_ = mw.WriteField("verifiedQty", verifiedQty)
	_ = mw.WriteField("note", note)
	part, _ := mw.CreateFormFile("file", "gate.jpg")
	_, _ = part.Write([]byte("jpeg-bytes-of-the-pallet"))
	_ = mw.Close()

	req := httptest.NewRequest(http.MethodPost, "/api/v1/stock-ins/"+stockInID+"/gate", &body)
	req.Header.Set("Authorization", "Bearer "+e.tokens[role])
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set(idem.Header, uuid.NewString())
	rec := httptest.NewRecorder()
	e.handler.ServeHTTP(rec, req)
	var parsed map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &parsed)
	return rec.Code, parsed
}

// draftStockIn creates an unconfirmed receipt with no purchase line behind it.
func (e *env) draftStockIn(t *testing.T, itemID, vendorID, day, netQty string) string {
	t.Helper()
	rec, body := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/stock-ins", map[string]any{
		"fulfilmentDate": day, "vendorId": vendorID, "itemId": itemID,
		"netQty": netQty, "rate": "40",
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("draft stock-in: %d %s", rec.Code, rec.Body.String())
	}
	return body["id"].(string)
}

// TestStockInCannotCompleteWithoutTheGate is the headline criterion. The check
// lives on the server, not the screen, because the screen is exactly what
// somebody skimming would go around.
func TestStockInCannotCompleteWithoutTheGate(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)
	vendorID := e.seedVendor(t)
	day := "2026-12-22"

	id := e.draftStockIn(t, appleID, vendorID, day, "100")

	rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/stock-ins/"+id+"/confirm", nil, "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("confirm before the gate: want 409, got %d %s", rec.Code, rec.Body.String())
	}
	// And nothing reached the ledger: a zero-balance account has no row at all,
	// so the absence of the account IS the assertion here.
	if e.ledgerAccountExists(t, "stock_item", appleID+"/A") {
		t.Error("a receipt that never passed the gate still posted to stock")
	}

	if code, _ := e.gateStockIn(t, rbac.RoleAdmin, id, "100"); code != http.StatusOK {
		t.Fatalf("gate: %d", code)
	}
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/stock-ins/"+id+"/confirm", nil, ""); rec.Code != http.StatusOK {
		t.Fatalf("confirm after the gate: %d %s", rec.Code, rec.Body.String())
	}
	e.ledgerCheck(t, "stock_item", appleID+"/A", "100")
}

// TestGateShortCountEntersStockAndIsFlagged is the skimming case end to end:
// 100 recorded, 90 actually there. Stock must become 90 — a ledger that says
// 100 when 90 is on the floor is worse than having no gate — and the 10 must
// reach the Admin rather than being quietly absorbed.
func TestGateShortCountEntersStockAndIsFlagged(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)
	vendorID := e.seedVendor(t)
	day := "2026-12-23"

	id := e.draftStockIn(t, appleID, vendorID, day, "100")

	code, gated := e.gateWithPhoto(t, rbac.RoleAdmin, id, "90", "two crates short on the truck")
	if code != http.StatusOK {
		t.Fatalf("gate with photo: %d %v", code, gated)
	}
	if gated["mismatch"] != true {
		t.Errorf("a 100-vs-90 count did not report a mismatch: %v", gated)
	}
	if gated["difference"] != "-10" {
		t.Errorf("difference = %v, want -10", gated["difference"])
	}
	if gated["hasProof"] != true {
		t.Error("the attached photo was not recorded")
	}

	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/stock-ins/"+id+"/confirm", nil, ""); rec.Code != http.StatusOK {
		t.Fatalf("confirm: %d", rec.Code)
	}
	// What arrived is what is in stock — not what was claimed.
	e.ledgerCheck(t, "stock_item", appleID+"/A", "90")

	// And it is on the Admin's list, with both names on the row.
	_, report := e.call(t, rbac.RoleAdmin, http.MethodGet, "/stock-ins/gate-mismatches", nil, "")
	rows := report["rows"].([]any)
	if len(rows) != 1 {
		t.Fatalf("%d mismatch rows, want 1: %v", len(rows), rows)
	}
	row := rows[0].(map[string]any)
	if row["recordedQty"] != "100" || row["verifiedQty"] != "90" || row["difference"] != "-10" {
		t.Errorf("mismatch row = %v", row)
	}
	if row["hasProof"] != true {
		t.Error("the report does not show that proof exists")
	}
	if n, _ := report["shortRows"].(float64); n != 1 {
		t.Errorf("shortRows = %v, want 1", n)
	}
}

// TestGateIsRecordedOnce: a gate you can re-enter is not a control. Verify 90,
// see the flag, re-verify 100 to clear it — that is the hole.
func TestGateIsRecordedOnce(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)
	vendorID := e.seedVendor(t)
	id := e.draftStockIn(t, appleID, vendorID, "2026-12-24", "100")

	if code, _ := e.gateStockIn(t, rbac.RoleAdmin, id, "90"); code != http.StatusOK {
		t.Fatalf("first gate: %d", code)
	}
	code, _ := e.gateStockIn(t, rbac.RoleAdmin, id, "100")
	if code != http.StatusConflict {
		t.Fatalf("second gate: want 409, got %d — the discrepancy could be erased", code)
	}

	// The original count stands.
	_, report := e.call(t, rbac.RoleAdmin, http.MethodGet, "/stock-ins/gate-mismatches", nil, "")
	rows := report["rows"].([]any)
	if len(rows) != 1 || rows[0].(map[string]any)["verifiedQty"] != "90" {
		t.Errorf("the re-gate changed the record: %v", rows)
	}
}

// TestGateProofIsAdminOnly: "proof viewable by Admin only, denied to other
// roles". The general /media route is GRD-scoped, which a Supervisor holds —
// which is why this proof is served from its own STK:Full route instead.
func TestGateProofIsAdminOnly(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)
	vendorID := e.seedVendor(t)
	id := e.draftStockIn(t, appleID, vendorID, "2026-12-25", "50")

	if code, _ := e.gateWithPhoto(t, rbac.RoleAdmin, id, "50", ""); code != http.StatusOK {
		t.Fatalf("gate: %d", code)
	}

	if rec := e.callBinary(t, rbac.RoleAdmin, http.MethodGet, "/stock-ins/"+id+"/proof"); rec.Code != http.StatusOK {
		t.Errorf("admin reading the proof: want 200, got %d", rec.Code)
	}
	for _, role := range []string{rbac.RoleSupervisor, rbac.RolePacker, rbac.RoleDriver} {
		if rec := e.callBinary(t, role, http.MethodGet, "/stock-ins/"+id+"/proof"); rec.Code != http.StatusForbidden {
			t.Errorf("%s reading the proof: want 403, got %d", role, rec.Code)
		}
	}
	// The mismatch report is Admin-only for the same reason.
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodGet, "/stock-ins/gate-mismatches", nil, ""); rec.Code != http.StatusForbidden {
		t.Errorf("supervisor reading the mismatch report: want 403, got %d", rec.Code)
	}
}

// TestGateRefusesTheBuyerVerifyingTheirOwnPurchase. Without this the gate is a
// button the skimmer presses on the way past: record 100, buy 90, verify 90 as
// though it were correct, and no discrepancy ever appears.
func TestGateRefusesTheBuyerVerifyingTheirOwnPurchase(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)
	day := "2026-12-26"

	// The Supervisor records the mandi purchase — and nothing else, so the
	// purchase line is still waiting for its receipt.
	vendorID := e.seedVendor(t)
	rec, pb := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/purchases", map[string]any{
		"vendorId": vendorID, "fulfilmentDate": day,
		"lines": []map[string]any{{"itemId": appleID, "qty": "100", "rate": "40", "cratesTaken": 0}},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("purchase: %d %s", rec.Code, rec.Body.String())
	}
	lineID := pb["lineIds"].([]any)[0].(string)

	rec, body := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/stock-ins", map[string]any{
		"fulfilmentDate": day, "vendorId": vendorID, "itemId": appleID,
		"purchaseLineId": lineID, "netQty": "100", "rate": "40",
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("stock-in against the purchase line: %d %s", rec.Code, rec.Body.String())
	}
	id := body["id"].(string)

	// …so the Supervisor may not also be the one who verifies it.
	code, _ := e.gateStockIn(t, rbac.RoleSupervisor, id, "100")
	if code != http.StatusForbidden {
		t.Fatalf("the buyer gating their own purchase: want 403, got %d", code)
	}

	// Somebody else can.
	if code, _ := e.gateStockIn(t, rbac.RoleAdmin, id, "100"); code != http.StatusOK {
		t.Fatalf("a different person gating it: want 200, got %d", code)
	}
}

// gateForTest puts a receipt through the goods-in gate at exactly the recorded
// quantity, so an existing fixture's arithmetic is unchanged by request #6.
//
// Gated as Admin deliberately: in most fixtures the Supervisor is also the
// buyer, and the gate refuses the buyer verifying their own purchase — which is
// the whole point of the control, so the fixtures work around it the way the
// warehouse does, by having somebody else check the goods in.
func (e *env) gateForTest(t *testing.T, stockInID string) {
	t.Helper()
	pool := pgtest.Pool(t)
	ctx := tenancy.WithScope(context.Background(), tenancy.Scope{TenantID: e.tenantID})
	tx, err := tenancy.Begin(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	var qty, gated, recordedBy string
	err = tx.QueryRow(ctx, `SELECT trim_scale(qty)::text, COALESCE(gate_at::text, ''),
		COALESCE(created_by::text, '')
		FROM stock_ins WHERE tenant_id = current_tenant() AND id = $1`,
		uuid.MustParse(stockInID)).Scan(&qty, &gated, &recordedBy)
	tx.Rollback(ctx)
	if err != nil {
		t.Fatalf("gateForTest reading %s: %v", stockInID, err)
	}
	if gated != "" {
		return // already through the gate
	}
	// Whoever recorded the receipt cannot gate it, so pick anybody else. The
	// fixtures record as Supervisor or Admin depending on the flow, so this
	// resolves it rather than hard-coding one role and failing on the other.
	gater := rbac.RoleAdmin
	if recordedBy == e.userID(t, rbac.RoleAdmin) {
		gater = rbac.RoleSupervisor
	}
	if code, body := e.gateStockIn(t, gater, stockInID, qty); code != http.StatusOK {
		t.Fatalf("gateForTest %s at qty %s as %s: %d %v", stockInID, qty, gater, code, body)
	}
}

// ledgerAccountExists reports whether an account has been touched at all. A
// zero balance and a never-posted account are different things, and only the
// second one means "nothing happened".
func (e *env) ledgerAccountExists(t *testing.T, kind, key string) bool {
	t.Helper()
	pool := pgtest.Pool(t)
	ctx := tenancy.WithScope(context.Background(), tenancy.Scope{TenantID: e.tenantID})
	tx, err := tenancy.Begin(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	var n int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM ledger_accounts
		WHERE tenant_id = current_tenant() AND kind = $1 AND key = $2`, kind, key).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n > 0
}

// Improvement #9: the person who entered the receipt cannot wave it through.
//
// The gate already refused the BUYER of the linked purchase, but a receipt
// keyed and gated by the same person on one screen slipped straight past —
// which is what the client saw: a red "not been through the gate" warning above
// a fully active "Receive & confirm" button.
func TestGateRefusesWhoeverRecordedTheReceipt(t *testing.T) {
	e := newEnv(t)
	appleID, _, _ := e.seedCatalog(t)
	vendorID := e.seedVendor(t)

	// The Supervisor keys the receipt…
	id := e.draftStockIn(t, appleID, vendorID, "2026-12-29", "80")

	// …so the Supervisor may not verify it, even though STK:Write allows the route.
	if code, _ := e.gateStockIn(t, rbac.RoleSupervisor, id, "80"); code != http.StatusForbidden {
		t.Fatalf("the person who recorded the receipt gating it: want 403, got %d", code)
	}
	// And it cannot be confirmed either, so nothing enters stock unverified.
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/stock-ins/"+id+"/confirm", nil, ""); rec.Code != http.StatusConflict {
		t.Errorf("confirm of an ungated receipt: want 409, got %d", rec.Code)
	}

	// A second person can.
	if code, _ := e.gateStockIn(t, rbac.RoleAdmin, id, "80"); code != http.StatusOK {
		t.Fatalf("a different person gating it: want 200, got %d", code)
	}
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/stock-ins/"+id+"/confirm", nil, ""); rec.Code != http.StatusOK {
		t.Errorf("confirm after an independent gate check: want 200, got %d", rec.Code)
	}
}
