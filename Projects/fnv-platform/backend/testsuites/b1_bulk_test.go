package testsuites

import (
	"bytes"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"
	"github.com/xuri/excelize/v2"

	"github.com/netsphere/fnv-platform/backend/internal/platform/idem"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

func xlsxUpload(t *testing.T, rows [][]any) (*bytes.Buffer, string) {
	t.Helper()
	f := excelize.NewFile()
	sheet := f.GetSheetName(0)
	for i, row := range rows {
		for j, v := range row {
			cell, _ := excelize.CoordinatesToCellName(j+1, i+1)
			if err := f.SetCellValue(sheet, cell, v); err != nil {
				t.Fatal(err)
			}
		}
	}
	var file bytes.Buffer
	if err := f.Write(&file); err != nil {
		t.Fatal(err)
	}

	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	part, err := mw.CreateFormFile("file", "upload.xlsx")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := part.Write(file.Bytes()); err != nil {
		t.Fatal(err)
	}
	_ = mw.Close()
	return &body, mw.FormDataContentType()
}

func (e *env) upload(t *testing.T, role, path string, body *bytes.Buffer, contentType string) (*httptest.ResponseRecorder, map[string]any) {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "/api/v1"+path, body)
	req.Header.Set("Authorization", "Bearer "+e.tokens[role])
	req.Header.Set("Content-Type", contentType)
	req.Header.Set(idem.Header, uuid.NewString())
	rec := httptest.NewRecorder()
	e.handler.ServeHTTP(rec, req)
	var parsed map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &parsed)
	return rec, parsed
}

func TestVendorBulkUpload(t *testing.T) {
	e := newEnv(t)

	// Existing vendor to collide with (TC-VND-02 shape).
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Suresh Bhaji", "type": "mandi", "phone": "9000000011"}, ""); rec.Code != http.StatusCreated {
		t.Fatalf("seed vendor: %d", rec.Code)
	}

	body, ct := xlsxUpload(t, [][]any{
		{"Name", "Type", "Phone", "Address", "GSTIN", "Opening Balance"},
		{"Anand Farm", "farm", "9000000012", "Katni Road", "", 2500},
		{"Suresh Bhaji", "mandi", "9000000011", "", "", 0}, // duplicate of existing
		{"Bharat Traders", "mandi", "9000000013", "", "", ""},
		{"Bharat Traders", "mandi", "9000000013", "", "", 0}, // in-file duplicate
		{"", "", "", "", "", ""},                             // blank row skipped
	})
	rec, report := e.upload(t, rbac.RoleAdmin, "/vendors/bulk-import", body, ct)
	if rec.Code != http.StatusOK {
		t.Fatalf("bulk upload: %d %s", rec.Code, rec.Body.String())
	}
	if int(report["created"].(float64)) != 2 {
		t.Fatalf("created = %v, want 2", report["created"])
	}
	rejected := report["rejected"].([]any)
	if len(rejected) != 2 {
		t.Fatalf("rejected = %v, want 2 rows", rejected)
	}

	// The opening balance landed on the khata.
	rec, list := e.call(t, rbac.RoleAdmin, http.MethodGet, "/vendors", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatal(rec.Code)
	}
	for _, v := range list["vendors"].([]any) {
		vendor := v.(map[string]any)
		if vendor["name"] == "Anand Farm" && vendor["balance"] != "2500" {
			t.Fatalf("Anand Farm balance = %v, want 2500", vendor["balance"])
		}
	}
}

func TestItemBulkImport(t *testing.T) {
	e := newEnv(t)

	body, ct := xlsxUpload(t, [][]any{
		{"Product Code", "Name EN", "Name HI", "Category", "Base UOM", "Buffer %", "Crate Kg", "Aliases"},
		{"OKR-01", "Okra", "bhindi", "Vegetable", "kg", 5, 15, "OKRA-L, BHINDI7"},
		{"TMT-01", "Tomato", "tamatar", "Vegetable", "kg", "", 20, ""},
		{"TMT-01", "Tomato Again", "", "", "", "", "", ""},           // duplicate code in file
		{"BAD-01", "Bad Buffer", "", "", "", "not-a-number", "", ""}, // invalid numeric
	})
	rec, report := e.upload(t, rbac.RoleAdmin, "/items/bulk-import", body, ct)
	if rec.Code != http.StatusOK {
		t.Fatalf("bulk import: %d %s", rec.Code, rec.Body.String())
	}
	if int(report["created"].(float64)) != 2 {
		t.Fatalf("created = %v, want 2 (report: %v)", report["created"], report)
	}
	if len(report["rejected"].([]any)) != 2 {
		t.Fatalf("rejected = %v, want 2", report["rejected"])
	}

	// Alias from the file is searchable.
	rec, items := e.call(t, rbac.RoleAdmin, http.MethodGet, "/items?q=bhindi7", nil, "")
	if rec.Code != http.StatusOK || len(items["items"].([]any)) != 1 {
		t.Fatalf("alias search after bulk import: %d %v", rec.Code, items)
	}

	// Missing mandatory column fails structurally, naming it.
	body2, ct2 := xlsxUpload(t, [][]any{
		{"Name EN", "Category"},
		{"Mystery", "Fruit"},
	})
	rec, errBody := e.upload(t, rbac.RoleAdmin, "/items/bulk-import", body2, ct2)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("missing column: %d", rec.Code)
	}
	if msg := errBody["error"].(string); !contains(msg, "product code") {
		t.Fatalf("error must name the missing column: %q", msg)
	}
}

func contains(s, sub string) bool { return bytes.Contains([]byte(s), []byte(sub)) }
