package testsuites

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"

	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/platform/pgtest"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenantcfg"
)

// callBinary makes an authenticated request and returns the raw recorder
// without parsing the body as JSON — used for binary responses like the
// invoice PDF.
func (e *env) callBinary(t *testing.T, role, method, path string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, "/api/v1"+path, nil)
	req.Header.Set("Authorization", "Bearer "+e.tokens[role])
	rec := httptest.NewRecorder()
	e.handler.ServeHTTP(rec, req)
	return rec
}

// setBranding writes tenant branding so the PDF renderer exercises the full
// seller identity / bank / footer blocks (FR-TEN-02). Runs as a platform op,
// mirroring seedTenant's transaction style.
func (e *env) setBranding(t *testing.T, b tenantcfg.Branding) {
	t.Helper()
	ctx := tenancy.WithScope(context.Background(), tenancy.Scope{TenantID: e.tenantID})
	pool := pgtest.Pool(t)
	tx, err := tenancy.BeginPlatform(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if err := tenantcfg.SaveBranding(ctx, tx, b); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
}

// TestInvoicePDF issues a Flipkart invoice with a grade-B line at 50% (the
// E2E-02 shape) and asserts GET /invoices/{id}/pdf returns a valid,
// tenant-scoped, RBAC-gated PDF. Runs against the real DB as a non-superuser
// role so RLS is exercised.
func TestInvoicePDF(t *testing.T) {
	e := newEnv(t)
	e.setBranding(t, tenantcfg.Branding{
		BusinessName:  "Nilgiri Fresh",
		LegalName:     "Nilgiri Fruits & Vegetables Pvt Ltd",
		GSTIN:         "23ABCDE1234F1Z5",
		PAN:           "ABCDE1234F",
		AddressLine1:  "12 Wright Town Market",
		City:          "Jabalpur",
		State:         "Madhya Pradesh",
		StateCode:     "23",
		Pincode:       "482002",
		Phone:         "9555550100",
		Email:         "billing@nilgiri.example",
		InvoiceFooter: "This is a computer-generated invoice.",
		InvoiceTerms:  "Payment due within 15 days.",
		BankName:      "State Bank of India",
		BankAccountNo: "1234567890",
		BankIFSC:      "SBIN0001234",
		BankBranch:    "Jabalpur Main",
		PrimaryColor:  "#0F6E56",
	})

	invoiceID := e.issueFlipkartGradeBInvoice(t)

	// Happy path: Admin (INV full) can download the PDF.
	rec := e.callBinary(t, rbac.RoleAdmin, http.MethodGet, "/invoices/"+invoiceID+"/pdf")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET pdf: status %d, body %s", rec.Code, rec.Body.String())
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/pdf" {
		t.Fatalf("Content-Type = %q, want application/pdf", ct)
	}
	if cd := rec.Header().Get("Content-Disposition"); cd == "" {
		t.Fatalf("missing Content-Disposition")
	}
	body := rec.Body.Bytes()
	if len(body) == 0 {
		t.Fatal("empty PDF body")
	}
	if len(body) < 5 || string(body[:5]) != "%PDF-" {
		t.Fatalf("body is not a PDF: first bytes %q", string(body[:min(len(body), 8)]))
	}
	// Dump a sample PDF for manual review when PDF_DUMP is set:
	//   PDF_DUMP=/tmp/invoice.pdf go test -run TestInvoicePDF ./testsuites/
	if dst := os.Getenv("PDF_DUMP"); dst != "" {
		if err := os.WriteFile(dst, body, 0o644); err != nil {
			t.Fatalf("PDF_DUMP write: %v", err)
		}
		t.Logf("wrote sample PDF (%d bytes) to %s", len(body), dst)
	}

	// Supervisor has INV read -> allowed.
	if rec := e.callBinary(t, rbac.RoleSupervisor, http.MethodGet, "/invoices/"+invoiceID+"/pdf"); rec.Code != http.StatusOK {
		t.Fatalf("supervisor pdf: status %d", rec.Code)
	}
	// Packer has no INV permission -> forbidden.
	if rec := e.callBinary(t, rbac.RolePacker, http.MethodGet, "/invoices/"+invoiceID+"/pdf"); rec.Code != http.StatusForbidden {
		t.Fatalf("packer pdf: status %d, want 403", rec.Code)
	}
	// Unknown invoice -> 404.
	if rec := e.callBinary(t, rbac.RoleAdmin, http.MethodGet, "/invoices/"+uuid.NewString()+"/pdf"); rec.Code != http.StatusNotFound {
		t.Fatalf("missing invoice pdf: status %d, want 404", rec.Code)
	}
}

// issueFlipkartGradeBInvoice runs the E2E-02 day (grade-A + grade-B-at-50% lot)
// end to end and returns the issued invoice id.
func (e *env) issueFlipkartGradeBInvoice(t *testing.T) string {
	t.Helper()
	flipkart := e.channelID(t, "FLIPKART")
	day := "2026-08-11"

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "GRP", "nameEn": "Grapes", "nameHi": "angoor", "aliases": "GRP-ALIAS",
	}, "")
	grapeID := body["id"].(string)
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items/"+grapeID+"/channel-links",
		map[string]any{"channelId": flipkart, "channelCode": "4006381333931"}, ""); rec.Code != http.StatusCreated {
		t.Fatal("EAN link failed")
	}

	rec, body = e.importIndent(t, flipkart, day, "", false, [][]any{
		indentHeader,
		{"FLP-01", "4006381333931", "Grapes", 20, "kg", 50},
		{"FLP-01", "GRP-ALIAS", "Grapes", 10, "kg", 50},
	})
	if rec.Code != http.StatusCreated {
		t.Fatal("flipkart import failed")
	}
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/channels/"+flipkart+"/stores", nil, "")
	storeID := body["stores"].([]any)[0].(map[string]any)["id"].(string)

	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "FLP Vendor", "type": "farm", "phone": "9555550201"}, "")
	vendorID := body["id"].(string)
	for _, lot := range []struct{ qty, a, b string }{{"20", "20", "0"}, {"10", "0", "10"}} {
		rec, body = e.call(t, rbac.RoleSupervisor, http.MethodPost, "/stock-ins", map[string]any{
			"fulfilmentDate": day, "vendorId": vendorID, "itemId": grapeID, "netQty": lot.qty, "rate": "35",
		}, "")
		siID := body["id"].(string)
		e.gateForTest(t, siID)
		if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/stock-ins/"+siID+"/confirm", nil, ""); rec.Code != http.StatusOK {
			t.Fatal("confirm failed")
		}
		if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/gradings", map[string]any{
			"stockInId": siID, "gradeA": lot.a, "gradeB": lot.b, "reject": "0",
		}, ""); rec.Code != http.StatusCreated {
			t.Fatal("grading failed")
		}
	}

	packerID := e.userID(t, rbac.RolePacker)
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/work-orders", map[string]any{
		"fulfilmentDate": day, "assignedUserId": packerID,
		"lines": []map[string]any{
			{"itemId": grapeID, "grade": "A", "targetQty": "20", "packCount": 4, "channelId": flipkart, "storeId": storeID},
			{"itemId": grapeID, "grade": "B", "targetQty": "10", "packCount": 2, "channelId": flipkart, "storeId": storeID},
		},
	}, ""); rec.Code != http.StatusCreated {
		t.Fatal("WO failed")
	}
	rec, body = e.call(t, rbac.RolePacker, http.MethodGet, "/work-orders?date="+day, nil, "")
	for _, l := range body["workOrders"].([]any)[0].(map[string]any)["lines"].([]any) {
		m := l.(map[string]any)
		if rec, _ := e.call(t, rbac.RolePacker, http.MethodPost, "/work-order-lines/"+m["id"].(string)+"/packing",
			map[string]any{"inputQty": m["targetQty"].(string), "goodQty": m["targetQty"].(string)}, ""); rec.Code != http.StatusCreated {
			t.Fatal("packing failed")
		}
	}
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodGet, "/segregation?date="+day, nil, "")
	for _, l := range body["stores"].([]any)[0].(map[string]any)["lines"].([]any) {
		if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPatch,
			"/segregation/lines/"+l.(map[string]any)["id"].(string), map[string]any{}, ""); rec.Code != http.StatusOK {
			t.Fatal("seg confirm failed")
		}
	}
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/segregation/stores/"+storeID+"/complete",
		map[string]any{"date": day}, ""); rec.Code != http.StatusOK {
		t.Fatal("seg complete failed")
	}
	driverID := e.userID(t, rbac.RoleDriver)
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/drivers", map[string]any{
		"userId": driverID, "licenseNumber": "MP20-FLP2", "licenseExpiry": "2027-06-30",
	}, ""); rec.Code != http.StatusOK {
		t.Fatal("driver failed")
	}
	rec, body = e.call(t, rbac.RoleSupervisor, http.MethodPost, "/dispatches", map[string]any{
		"fulfilmentDate": day, "driverUserId": driverID, "vehicleNumber": "MP20 FL 9", "gate": "Gate 1",
		"stores": []map[string]any{{"storeId": storeID, "crates": 3}},
	}, "")
	dispatchID := body["id"].(string)
	e.clearTripForDeparture(t, dispatchID)
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/dispatches/"+dispatchID+"/confirm", nil, ""); rec.Code != http.StatusOK {
		t.Fatal("dispatch confirm failed")
	}
	rec, body = e.call(t, rbac.RoleDriver, http.MethodGet, "/dispatches/"+dispatchID+"/trip", nil, "")
	recLines := []map[string]any{}
	for _, l := range body["lines"].([]any) {
		m := l.(map[string]any)
		recLines = append(recLines, map[string]any{"dispatchLineId": m["id"], "acceptedQty": m["qty"]})
	}
	if rec, _ := e.call(t, rbac.RoleDriver, http.MethodPost, "/dispatches/"+dispatchID+"/receivings",
		map[string]any{"storeId": storeID, "lines": recLines}, ""); rec.Code != http.StatusCreated {
		t.Fatal("receiving failed")
	}

	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/pos?date="+day, nil, "")
	poID := body["pos"].([]any)[0].(map[string]any)["id"].(string)
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/invoices/from-po/"+poID, nil, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("invoice draft: %d %v", rec.Code, body)
	}
	invoiceID := body["id"].(string)
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/invoices/"+invoiceID+"/issue", nil, ""); rec.Code != http.StatusOK {
		t.Fatal("issue failed")
	}
	return invoiceID
}
