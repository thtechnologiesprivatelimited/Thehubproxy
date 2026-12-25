package testsuites

import (
	"bytes"
	"context"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/xuri/excelize/v2"

	"github.com/netsphere/fnv-platform/backend/internal/platform/idem"
	"github.com/netsphere/fnv-platform/backend/internal/platform/pgtest"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

// importIndent uploads an indent XLSX through the full stack.
func (e *env) importIndent(t *testing.T, channelID, date, mode string, override bool, rows [][]any) (*httptest.ResponseRecorder, map[string]any) {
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
	part, _ := mw.CreateFormFile("file", "indent.xlsx")
	_, _ = part.Write(file.Bytes())
	_ = mw.WriteField("channelId", channelID)
	_ = mw.WriteField("fulfilmentDate", date)
	if mode != "" {
		_ = mw.WriteField("mode", mode)
	}
	if override {
		_ = mw.WriteField("override", "1")
	}
	_ = mw.Close()

	req := httptest.NewRequest(http.MethodPost, "/api/v1/imports", &body)
	req.Header.Set("Authorization", "Bearer "+e.tokens[rbac.RoleAdmin])
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set(idem.Header, uuid.NewString())
	rec := httptest.NewRecorder()
	e.handler.ServeHTTP(rec, req)
	var parsed map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &parsed)
	return rec, parsed
}

func (e *env) channelID(t *testing.T, code string) string {
	t.Helper()
	_, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/channels", nil, "")
	for _, c := range body["channels"].([]any) {
		ch := c.(map[string]any)
		if ch["code"] == code {
			return ch["id"].(string)
		}
	}
	t.Fatalf("channel %s not found", code)
	return ""
}

// seedCatalog creates apple (crate 20kg, buffer 5%, wastage override 10%,
// alias ALIAS-APL, Blinkit code BLK-APL) and beans (Blinkit code BLK-BNS).
func (e *env) seedCatalog(t *testing.T) (appleID, beansID, blinkitID string) {
	t.Helper()
	blinkitID = e.channelID(t, "BLINKIT")

	rec, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "APL", "nameEn": "Apple", "nameHi": "seb",
		"bufferPct": "5", "wastagePctOverride": "10", "crateKg": "20",
		"uomConversions": map[string]any{"crate": 20},
		"aliases":        "ALIAS-APL",
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("apple: %d %s", rec.Code, rec.Body.String())
	}
	appleID = body["id"].(string)
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodPost, "/items", map[string]any{
		"productCode": "BNS", "nameEn": "Beans", "nameHi": "sem",
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatal(rec.Code)
	}
	beansID = body["id"].(string)

	for item, code := range map[string]string{appleID: "BLK-APL", beansID: "BLK-BNS"} {
		if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/items/"+item+"/channel-links",
			map[string]any{"channelId": blinkitID, "channelCode": code}, ""); rec.Code != http.StatusCreated {
			t.Fatalf("link %s: %d", code, rec.Code)
		}
	}
	return appleID, beansID, blinkitID
}

var indentHeader = []any{"Store Code", "Item Code", "Item Name", "Qty", "UOM", "Rate"}

func TestImportMatchQuarantineAndResolution(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)

	rec, body := e.importIndent(t, blinkit, "2026-07-16", "", false, [][]any{
		indentHeader,
		{"JBP-01", "BLK-APL", "Apple", 40, "kg", 62},
		{"JBP-02", "ALIAS-APL", "Apple", 2, "crate", 62}, // matched via alias, crate→40kg
		{"JBP-01", "BLK-BNS", "Beans", 25, "kg", 34},
		{"JBP-01", "BLK-NEW", "Dragon fruit", 6, "kg", 120}, // unknown → quarantine
		{"JBP-02", "BLK-APL", "Apple", "oops", "kg", 62},    // bad qty → rejected
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("import: %d %s", rec.Code, rec.Body.String())
	}
	indentID := body["indentId"].(string)
	summary := body["summary"].(map[string]any)
	if summary["matched"].(float64) != 3 || summary["quarantined"].(float64) != 1 {
		t.Fatalf("summary = %v", summary)
	}
	if len(summary["rejected"].([]any)) != 1 {
		t.Fatalf("rejected = %v", summary["rejected"])
	}

	// Requirement: apple 40 + 2×20 = 80 kg; beans 25; dragon fruit excluded.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/requirements?date=2026-07-16", nil, "")
	if rec.Code != http.StatusOK {
		t.Fatal(rec.Code)
	}
	items := body["items"].([]any)
	if len(items) != 2 {
		t.Fatalf("requirement items = %v", items)
	}
	if q := findItem(items, "Apple")["totalQty"].(string); q != "80" {
		t.Fatalf("apple requirement = %s, want 80 (UOM conversion)", q)
	}
	if body["openQuarantine"].(float64) != 1 {
		t.Fatalf("openQuarantine = %v", body["openQuarantine"])
	}

	// Auto-created store flagged for review (FR-CHN-04).
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/channels/"+blinkit+"/stores", nil, "")
	auto := 0
	for _, s := range body["stores"].([]any) {
		if s.(map[string]any)["autoCreated"].(bool) {
			auto++
		}
	}
	if auto != 2 {
		t.Fatalf("auto-created stores = %d, want 2", auto)
	}

	// Resolve the quarantined code by creating a new item inline.
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/indents/"+indentID+"/quarantine", nil, "")
	rowID := body["rows"].([]any)[0].(map[string]any)["id"].(string)
	rec, _ = e.call(t, rbac.RoleAdmin, http.MethodPost, "/quarantine/"+rowID+"/resolve",
		map[string]any{"newItem": map[string]any{"productCode": "DRG", "nameEn": "Dragon fruit"}}, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("resolve: %d %s", rec.Code, rec.Body.String())
	}

	// The row joins the day requirement automatically (FR-IND-06)...
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/requirements?date=2026-07-16", nil, "")
	if len(body["items"].([]any)) != 3 || body["openQuarantine"].(float64) != 0 {
		t.Fatalf("post-resolution requirement = %v", body)
	}
	// ...and the mapping is remembered forever: a fresh import matches it.
	rec, body = e.importIndent(t, blinkit, "2026-07-17", "", false, [][]any{
		indentHeader,
		{"JBP-01", "BLK-NEW", "Dragon fruit", 3, "kg", 120},
	})
	if rec.Code != http.StatusCreated {
		t.Fatal(rec.Code)
	}
	if s := body["summary"].(map[string]any); s["matched"].(float64) != 1 || s["quarantined"].(float64) != 0 {
		t.Fatalf("remembered mapping: %v", s)
	}
}

func TestDuplicateImportFlow(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)
	day := "2026-07-18"
	base := [][]any{indentHeader, {"JBP-01", "BLK-APL", "Apple", 10, "kg", 60}}

	if rec, _ := e.importIndent(t, blinkit, day, "", false, base); rec.Code != http.StatusCreated {
		t.Fatal("first import failed")
	}

	// Second import with no choice: 409 with the three options (FR-IND-08).
	rec, body := e.importIndent(t, blinkit, day, "", false, base)
	if rec.Code != http.StatusConflict || body["duplicate"] != true {
		t.Fatalf("duplicate prompt: %d %v", rec.Code, body)
	}

	// Cancel leaves data untouched.
	rec, _ = e.importIndent(t, blinkit, day, "cancel", false, base)
	if rec.Code != http.StatusOK {
		t.Fatal(rec.Code)
	}
	_, req := e.call(t, rbac.RoleAdmin, http.MethodGet, "/requirements?date="+day, nil, "")
	if q := findItem(req["items"].([]any), "Apple")["totalQty"].(string); q != "10" {
		t.Fatalf("after cancel: %s", q)
	}

	// Merge adds POs.
	rec, _ = e.importIndent(t, blinkit, day, "merge", false, [][]any{indentHeader, {"JBP-02", "BLK-APL", "Apple", 5, "kg", 60}})
	if rec.Code != http.StatusCreated {
		t.Fatal(rec.Code)
	}
	_, req = e.call(t, rbac.RoleAdmin, http.MethodGet, "/requirements?date="+day, nil, "")
	if q := findItem(req["items"].([]any), "Apple")["totalQty"].(string); q != "15" {
		t.Fatalf("after merge: %s", q)
	}

	// Replace voids the earlier lines and installs the new ones.
	rec, _ = e.importIndent(t, blinkit, day, "replace", false, [][]any{indentHeader, {"JBP-01", "BLK-APL", "Apple", 99, "kg", 60}})
	if rec.Code != http.StatusCreated {
		t.Fatal(rec.Code)
	}
	_, req = e.call(t, rbac.RoleAdmin, http.MethodGet, "/requirements?date="+day, nil, "")
	if q := findItem(req["items"].([]any), "Apple")["totalQty"].(string); q != "99" {
		t.Fatalf("after replace: %s", q)
	}
}

func TestStructuralRejectNamesColumn(t *testing.T) {
	e := newEnv(t)
	_, _, blinkit := e.seedCatalog(t)
	rec, body := e.importIndent(t, blinkit, "2026-07-19", "", false, [][]any{
		{"Store Code", "Item Code", "Item Name"}, // no Qty column
		{"JBP-01", "BLK-APL", "Apple"},
	})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("structural reject: %d", rec.Code)
	}
	if msg := body["error"].(string); !strings.Contains(msg, "Qty") {
		t.Fatalf("error must name the missing column: %q", msg)
	}
}

func TestPurchasePlanFormulaAndAdjustment(t *testing.T) {
	e := newEnv(t)
	appleID, _, blinkit := e.seedCatalog(t)
	day := "2026-07-20"

	// Manual indent: exactly 100 kg apple demand (FR-IND-13 doubles as setup).
	rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/indents/manual", map[string]any{
		"channelId": blinkit, "fulfilmentDate": day,
		"lines": []map[string]any{{"storeCode": "JBP-01", "itemId": appleID, "qty": "100", "uom": "kg"}},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("manual indent: %d %s", rec.Code, rec.Body.String())
	}

	// Generate: gross = 100 × (1 + 5% + 10%) = 115; net = 115 (stock 0);
	// crate 20 kg → 6 crates = 120 (TC-PUR-01/03 shape, exact formula).
	rec, _ = e.call(t, rbac.RoleAdmin, http.MethodPost, "/purchase-plans/generate?date="+day, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("generate: %d %s", rec.Code, rec.Body.String())
	}
	rec, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/purchase-plans/"+day, nil, "")
	lines := body["lines"].([]any)
	if len(lines) != 1 {
		t.Fatalf("plan lines = %v", lines)
	}
	line := lines[0].(map[string]any)
	if line["computedQty"].(string) != "120" {
		t.Fatalf("computed = %v, want 120", line["computedQty"])
	}
	inputs := line["inputs"].(map[string]any)
	if inputs["gross"] != "115" || inputs["net"] != "115" || inputs["formula"] != "additive" ||
		inputs["wastageSrc"] != "override" || !strings.Contains(inputs["rounding"].(string), "6 crates") {
		t.Fatalf("inputs = %v", inputs)
	}
	if line["byChannel"].(map[string]any)["BLINKIT"] != "100" {
		t.Fatalf("channel breakdown = %v", line["byChannel"])
	}

	// Manual adjustment is preserved across regeneration; a changed computed
	// value gets flagged (FR-PUR-05/06).
	lineID := line["id"].(string)
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPatch, "/purchase-plans/"+day+"/lines/"+lineID,
		map[string]any{"adjustedQty": "140"}, ""); rec.Code != http.StatusOK {
		t.Fatal("adjust failed")
	}
	// Late demand arrives: +20 kg via merge.
	if rec, _ := e.importIndent(t, blinkit, day, "merge", false, [][]any{
		indentHeader, {"JBP-02", "BLK-APL", "Apple", 20, "kg", 60},
	}); rec.Code != http.StatusCreated {
		t.Fatal("late import failed")
	}
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/purchase-plans/generate?date="+day, nil, ""); rec.Code != http.StatusOK {
		t.Fatal("regenerate failed")
	}
	rec, body = e.call(t, rbac.RoleAdmin, http.MethodGet, "/purchase-plans/"+day, nil, "")
	line = body["lines"].([]any)[0].(map[string]any)
	// 120 × 1.15 = 138 → 7 crates = 140 computed; adjusted 140 kept; flagged.
	if line["adjustedQty"].(string) != "140" || line["changedSinceAdjust"].(bool) != true {
		t.Fatalf("after regenerate: %v", line)
	}
	if line["finalQty"].(string) != "140" {
		t.Fatalf("final = %v", line["finalQty"])
	}
}

func TestYieldFormulaBehindConfig(t *testing.T) {
	e := newEnv(t)
	appleID, _, blinkit := e.seedCatalog(t)
	day := "2026-07-21"

	// Flip the tenant to the yield-based formula.
	pool := pgtest.Pool(t)
	ctx := context.Background()
	ptx, err := tenancy.BeginPlatform(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ptx.Exec(ctx, `
		UPDATE tenants SET config = config || '{"purchase_formula":"yield"}' WHERE id = $1`,
		e.tenantID); err != nil {
		t.Fatal(err)
	}
	if err := ptx.Commit(ctx); err != nil {
		t.Fatal(err)
	}

	rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/indents/manual", map[string]any{
		"channelId": blinkit, "fulfilmentDate": day,
		"lines": []map[string]any{{"storeCode": "JBP-01", "itemId": appleID, "qty": "90", "uom": "kg"}},
	}, "")
	if rec.Code != http.StatusCreated {
		t.Fatal(rec.Code)
	}
	if rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/purchase-plans/generate?date="+day, nil, ""); rec.Code != http.StatusOK {
		t.Fatal("generate failed")
	}
	_, body := e.call(t, rbac.RoleAdmin, http.MethodGet, "/purchase-plans/"+day, nil, "")
	inputs := body["lines"].([]any)[0].(map[string]any)["inputs"].(map[string]any)
	// yield: 90 × 1.05 / 0.90 = 105; additive would give 90 × 1.15 = 103.5.
	if inputs["formula"] != "yield" || inputs["gross"] != "105" {
		t.Fatalf("yield inputs = %v", inputs)
	}
}

func findItem(items []any, nameEn string) map[string]any {
	for _, it := range items {
		m := it.(map[string]any)
		if m["nameEn"] == nameEn {
			return m
		}
	}
	return map[string]any{"totalQty": "MISSING"}
}
