package testsuites

import (
	"bytes"
	"net/http"
	"testing"

	"github.com/google/uuid"
	"github.com/xuri/excelize/v2"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// TestVendorDeactivateReactivate exercises the FR-VND-10 lifecycle the delete
// guard promises: a vendor is created, PATCH-deactivated (persisted), then
// PATCH-reactivated. Also asserts status validation and the 404 path.
func TestVendorDeactivateReactivate(t *testing.T) {
	e := newEnv(t)

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Lifecycle Vendor", "type": "mandi", "phone": "9555551010"}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create vendor: %d %s", rec.Code, rec.Body.String())
	}
	vendorID := body["id"].(string)

	// A brand-new vendor is active.
	if got := vendorStatus(t, e, vendorID); got != "active" {
		t.Fatalf("new vendor status = %q, want active", got)
	}

	// Deactivate → 200 {ok:true}, and the change persists.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPatch, "/vendors/"+vendorID,
		map[string]any{"status": "inactive"}, "")
	if rec.Code != http.StatusOK || body["ok"] != true {
		t.Fatalf("deactivate: %d %v", rec.Code, body)
	}
	if got := vendorStatus(t, e, vendorID); got != "inactive" {
		t.Fatalf("after deactivate status = %q, want inactive", got)
	}

	// Reactivate → active again.
	rec, _ = e.call(t, rbac.RoleAdmin, http.MethodPatch, "/vendors/"+vendorID,
		map[string]any{"status": "active"}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("reactivate: %d", rec.Code)
	}
	if got := vendorStatus(t, e, vendorID); got != "active" {
		t.Fatalf("after reactivate status = %q, want active", got)
	}

	// A partial edit leaves untouched fields alone and can rename.
	rec, _ = e.call(t, rbac.RoleAdmin, http.MethodPatch, "/vendors/"+vendorID,
		map[string]any{"phone": "9555559999"}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("partial patch: %d", rec.Code)
	}
	if got := vendorStatus(t, e, vendorID); got != "active" {
		t.Fatalf("phone-only patch flipped status to %q", got)
	}

	// Invalid status → 400.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch, "/vendors/"+vendorID,
		map[string]any{"status": "archived"}, ""); rec.Code != http.StatusBadRequest {
		t.Fatalf("bad status accepted: %d", rec.Code)
	}
	// Unknown vendor → 404.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch,
		"/vendors/00000000-0000-0000-0000-000000000000",
		map[string]any{"status": "inactive"}, ""); rec.Code != http.StatusNotFound {
		t.Fatalf("missing vendor patch: %d, want 404", rec.Code)
	}
}

// TestKhataExportXLSX covers FR-VND-08: GET /vendors/{id}/khata?export=xlsx
// returns a real workbook with the header row and a data row per entry, and a
// from/to window narrows the rows exactly as the JSON ledger does.
func TestKhataExportXLSX(t *testing.T) {
	e := newEnv(t)

	// Opening balance is the first khata entry; a dated payment is the second.
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors", map[string]any{
		"name": "Export Vendor", "type": "mandi", "phone": "9555552020", "openingBalance": "5000",
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create vendor: %d %s", rec.Code, rec.Body.String())
	}
	vendorID := body["id"].(string)

	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors/"+vendorID+"/payments",
		map[string]any{"amount": "1200", "mode": "upi", "reference": "UTR-EXP"}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("payment: %d", rec.Code)
	}

	// The JSON ledger has two entries (opening + payment); this is the export baseline.
	_, jsonBody := e.call(t, rbac.RoleAdmin, http.MethodGet, "/vendors/"+vendorID+"/khata", nil, "")
	if n := len(jsonBody["entries"].([]any)); n != 2 {
		t.Fatalf("json ledger entries = %d, want 2", n)
	}

	// Full export: valid xlsx, right headers, header row + 2 data rows.
	rec = e.callBinary(t, rbac.RoleAdmin, http.MethodGet, "/vendors/"+vendorID+"/khata?export=xlsx")
	if rec.Code != http.StatusOK {
		t.Fatalf("export: %d %s", rec.Code, rec.Body.String())
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" {
		t.Fatalf("Content-Type = %q", ct)
	}
	if cd := rec.Header().Get("Content-Disposition"); cd == "" {
		t.Fatal("missing Content-Disposition")
	}
	if rec.Body.Len() == 0 {
		t.Fatal("empty xlsx body")
	}
	rows := xlsxRows(t, rec.Body.Bytes())
	if len(rows) != 3 { // header + 2 entries
		t.Fatalf("xlsx rows = %d, want 3 (header + 2)", len(rows))
	}
	if rows[0][0] != "Date" || rows[0][1] != "Type" || rows[0][2] != "Delta" || rows[0][3] != "Running Balance" {
		t.Fatalf("header row = %v", rows[0])
	}

	// The from/to filter is honoured by the export just as by the JSON path: a
	// window ending before any entry existed narrows the sheet to the header
	// row alone. (Both entries carry the ledger's own now() timestamp, so a
	// past window necessarily excludes them.)
	const pastEnd = "2020-01-01"
	if _, jb := e.call(t, rbac.RoleAdmin, http.MethodGet, "/vendors/"+vendorID+"/khata?to="+pastEnd, nil, ""); len(jb["entries"].([]any)) != 0 {
		t.Fatalf("json past window not empty: %v", jb["entries"])
	}
	rec = e.callBinary(t, rbac.RoleAdmin, http.MethodGet, "/vendors/"+vendorID+"/khata?export=xlsx&to="+pastEnd)
	if rec.Code != http.StatusOK {
		t.Fatalf("windowed export: %d", rec.Code)
	}
	if rows := xlsxRows(t, rec.Body.Bytes()); len(rows) != 1 { // header only
		t.Fatalf("windowed rows = %d, want 1 (header only)", len(rows))
	}
}

// vendorStatus reads a vendor's status back from the list endpoint.
func vendorStatus(t *testing.T, e *env, vendorID string) string {
	t.Helper()
	// /vendors hides inactive vendors by default (the picker must not offer
	// them); this helper is checking the status field itself, so it asks for
	// the full list.
	_, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/vendors?includeInactive=1", nil, "")
	for _, v := range body["vendors"].([]any) {
		m := v.(map[string]any)
		if m["id"] == vendorID {
			return m["status"].(string)
		}
	}
	t.Fatalf("vendor %s not in list", vendorID)
	return ""
}

// xlsxRows opens a workbook from bytes and returns the first sheet's rows.
func xlsxRows(t *testing.T, raw []byte) [][]string {
	t.Helper()
	f, err := excelize.OpenReader(bytes.NewReader(raw))
	if err != nil {
		t.Fatalf("open workbook: %v", err)
	}
	defer f.Close()
	rows, err := f.GetRows(f.GetSheetName(0))
	if err != nil {
		t.Fatalf("read rows: %v", err)
	}
	return rows
}

// Developer request #4: purchase should offer only the vendors who supply the
// item. The association is seeded from purchase history, and an item nobody has
// bought yet falls back to the full list — an empty vendor dropdown stops the
// mandi run dead, while a long one merely slows it.
func TestVendorListFiltersByItem(t *testing.T) {
	e := newEnv(t)
	itemID, _, _ := e.seedCatalog(t)

	mkVendor := func(name string) string {
		rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
			map[string]any{"name": name, "type": "mandi", "phone": "90000" + name[:3]}, "")
		if rec.Code != http.StatusCreated {
			t.Fatalf("create vendor %s: %d", name, rec.Code)
		}
		return body["id"].(string)
	}
	supplier := mkVendor("Supplies Apples")
	other := mkVendor("Sells Something Else")

	names := func(query string) []string {
		_, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/vendors"+query, nil, "")
		out := []string{}
		for _, v := range body["vendors"].([]any) {
			out = append(out, v.(map[string]any)["name"].(string))
		}
		return out
	}

	// Nothing associated yet: the filter must not hide everyone.
	if got := names("?itemId=" + itemID); len(got) < 2 {
		t.Fatalf("with no associations the full list should show, got %v", got)
	}

	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items/"+itemID+"/vendors",
		map[string]any{"vendorId": supplier}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("associate: %d", rec.Code)
	}

	got := names("?itemId=" + itemID)
	if len(got) != 1 || got[0] != "Supplies Apples" {
		t.Fatalf("filtered list = %v, want only the associated supplier", got)
	}
	// The unfiltered list is untouched.
	if all := names(""); len(all) < 2 {
		t.Errorf("unfiltered list lost vendors: %v", all)
	}

	// Removing the association restores the fallback, and does not delete the
	// vendor.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodDelete,
		"/items/"+itemID+"/vendors/"+supplier, nil, ""); rec.Code != http.StatusOK {
		t.Fatalf("unlink: %d", rec.Code)
	}
	if got := names("?itemId=" + itemID); len(got) < 2 {
		t.Errorf("after unlinking, the fallback should show everyone, got %v", got)
	}
	_ = other
}

// Request #4's filter has to fail loudly on a bad id.
//
// The filter SQL only reaches its ::uuid cast when item_vendors holds a
// candidate row, so a typo'd itemId can fall straight through and return the
// entire vendor book with a 200. That is indistinguishable from the legitimate
// "this item has no suppliers yet" fallback, so a client bug would look like
// working software while the buyer picks from a list that was never filtered.
func TestVendorFilterRejectsAMalformedItemId(t *testing.T) {
	e := newEnv(t)
	e.seedVendor(t)

	rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodGet, "/vendors?itemId=not-a-uuid", nil, "")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("garbage itemId: want 400, got %d — an unfiltered 200 is a silent failure", rec.Code)
	}

	// An id that is well-formed but matches nothing still falls back to the
	// full book, which is the deliberate behaviour: an empty vendor dropdown
	// would stop the mandi run dead.
	rec, body := e.call(t, rbac.RoleSupervisor, http.MethodGet,
		"/vendors?itemId="+uuid.NewString(), nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("unknown itemId: want 200 (fallback), got %d", rec.Code)
	}
	if len(body["vendors"].([]any)) == 0 {
		t.Error("an item with no suppliers returned an empty vendor list instead of falling back")
	}
}

// Improvement #3: a vendor and an item can only be paired if somebody in the
// admin said they go together — enforced from BOTH directions, because the buy
// flow can start from either end.
//
// Item first (tap it on the buying list) narrows the vendor list. Vendor first
// ("New purchase") has no item yet, so nothing can be filtered there — instead
// the ITEM list is narrowed to what that vendor supplies. Between the two there
// is no path to a pairing nobody assigned.
func TestSupplierAssignmentFiltersBothDirections(t *testing.T) {
	e := newEnv(t)
	appleID, beansID, _ := e.seedCatalog(t)

	_, va := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Apple Only Mandi", "type": "mandi", "phone": "9811100011"}, "")
	appleVendor := va["id"].(string)
	_, vb := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Unassigned Mandi", "type": "mandi", "phone": "9811100022"}, "")
	freshVendor := vb["id"].(string)

	// Assign one vendor to one item.
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items/"+appleID+"/vendors",
		map[string]any{"vendorId": appleVendor}, ""); rec.Code != http.StatusOK && rec.Code != http.StatusCreated {
		t.Fatalf("assign supplier: %d", rec.Code)
	}

	// Direction 1 — item first: only that item's suppliers are offered.
	_, forApple := e.call(t, rbac.RoleSupervisor, http.MethodGet, "/vendors?itemId="+appleID, nil, "")
	names := []string{}
	for _, v := range forApple["vendors"].([]any) {
		names = append(names, v.(map[string]any)["name"].(string))
	}
	if len(names) != 1 || names[0] != "Apple Only Mandi" {
		t.Errorf("vendors for the apple: got %v, want only [Apple Only Mandi]", names)
	}

	// Direction 2 — vendor first: only the items they supply are offered.
	_, fromVendor := e.call(t, rbac.RoleSupervisor, http.MethodGet, "/items?suppliedBy="+appleVendor, nil, "")
	ids := map[string]bool{}
	for _, i := range fromVendor["items"].([]any) {
		ids[i.(map[string]any)["id"].(string)] = true
	}
	if !ids[appleID] {
		t.Error("the assigned item is missing from the vendor's item list")
	}
	if ids[beansID] {
		t.Error("an item this vendor was never assigned to is on offer — the pairing guard leaks")
	}

	// A vendor with NO assignments still sees everything: an empty list would
	// mean a newly added vendor could not be bought from at all.
	_, fromFresh := e.call(t, rbac.RoleSupervisor, http.MethodGet, "/items?suppliedBy="+freshVendor, nil, "")
	if len(fromFresh["items"].([]any)) < 2 {
		t.Errorf("an unassigned vendor sees %d items, want the full catalogue",
			len(fromFresh["items"].([]any)))
	}

	// And a malformed id fails loudly rather than silently offering everything.
	if rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodGet, "/items?suppliedBy=nonsense", nil, ""); rec.Code != http.StatusBadRequest {
		t.Errorf("malformed suppliedBy: want 400, got %d", rec.Code)
	}
}
