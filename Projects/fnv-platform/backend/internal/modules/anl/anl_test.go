package anl

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/xuri/excelize/v2"

	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/pgtest"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

const xlsxContentType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

// seedReports plants a minimal but complete graph so wastage and sales each
// return at least one row for 2026-01-10..2026-01-10. Everything is inserted
// under the context's tenant through tenancy.Begin, so the non-superuser test
// role writes with RLS active exactly as production does.
func seedReports(t *testing.T, ctx context.Context, pool *pgxpool.Pool) {
	t.Helper()
	tx, err := tenancy.Begin(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)

	roleID := uuid.New()
	driverID := uuid.New()
	channelID := uuid.New()
	storeID := uuid.New()
	itemID := uuid.New()
	vendorID := uuid.New()
	indentID := uuid.New()
	poID := uuid.New()
	dispatchID := uuid.New()
	dispatchLineID := uuid.New()

	exec := func(sql string, args ...any) {
		if _, err := tx.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("seed exec failed: %v\nSQL: %s", err, sql)
		}
	}

	exec(`INSERT INTO roles (tenant_id, id, name) VALUES (current_tenant(), $1, 'driver')`, roleID)
	exec(`INSERT INTO users (tenant_id, id, name, phone, role_id) VALUES (current_tenant(), $1, 'Driver', '9000000001', $2)`, driverID, roleID)
	exec(`INSERT INTO vendors (tenant_id, id, name, type) VALUES (current_tenant(), $1, 'Mandi Vendor', 'mandi')`, vendorID)
	exec(`INSERT INTO channels (tenant_id, id, name, code, id_scheme) VALUES (current_tenant(), $1, 'Blinkit', 'BLK', 'ean')`, channelID)
	exec(`INSERT INTO stores (tenant_id, id, channel_id, store_code) VALUES (current_tenant(), $1, $2, 'S001')`, storeID, channelID)
	exec(`INSERT INTO items (tenant_id, id, product_code, name_en, name_hi, base_uom) VALUES (current_tenant(), $1, 'TOM', 'Tomato', 'टमाटर', 'kg')`, itemID)

	// wastage report inputs: a confirmed stock-in fixes the avg rate, a
	// wastage record inside the window supplies the graded loss.
	exec(`INSERT INTO stock_ins (tenant_id, id, fulfilment_date, vendor_id, item_id, qty, rate, status)
	      VALUES (current_tenant(), $1, '2026-01-10', $2, $3, 100, 20, 'confirmed')`, uuid.New(), vendorID, itemID)
	exec(`INSERT INTO wastage_records (tenant_id, id, source, ref_id, item_id, qty, ts)
	      VALUES (current_tenant(), $1, 'grading', $2, $3, 5, '2026-01-10 09:00:00+00')`, uuid.New(), uuid.New(), itemID)

	// sales report inputs: an active PO gives the rate, a confirmed dispatch
	// line supplies the delivered quantity on the fulfilment date.
	exec(`INSERT INTO indents (tenant_id, id, channel_id, fulfilment_date, status)
	      VALUES (current_tenant(), $1, $2, '2026-01-10', 'active')`, indentID, channelID)
	exec(`INSERT INTO pos (tenant_id, id, indent_id, store_id, status)
	      VALUES (current_tenant(), $1, $2, $3, 'active')`, poID, indentID, storeID)
	exec(`INSERT INTO po_lines (tenant_id, id, po_id, item_id, channel_code, ordered_qty, base_qty, rate)
	      VALUES (current_tenant(), $1, $2, $3, 'BLK', 50, 50, 20)`, uuid.New(), poID, itemID)
	exec(`INSERT INTO dispatches (tenant_id, id, fulfilment_date, driver_user_id, vehicle_number, status)
	      VALUES (current_tenant(), $1, '2026-01-10', $2, 'MP20AB1234', 'confirmed')`, dispatchID, driverID)
	exec(`INSERT INTO dispatch_lines (tenant_id, id, dispatch_id, store_id, item_id, grade, qty)
	      VALUES (current_tenant(), $1, $2, $3, $4, 'A', 40)`, dispatchLineID, dispatchID, storeID, itemID)

	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
}

func TestReportXLSXExports(t *testing.T) {
	pool := pgtest.Pool(t)
	ctx, _ := pgtest.NewTenant(t, pool)
	seedReports(t, ctx, pool)
	d := modules.Deps{Pool: pool}

	cases := []struct {
		name     string
		handler  http.HandlerFunc
		target   string
		filename string
		headers  []string
	}{
		{
			name:     "wastage",
			handler:  wastage(d),
			target:   "/analytics/wastage?from=2026-01-10&to=2026-01-10&export=xlsx",
			filename: `attachment; filename="wastage-2026-01-10_2026-01-10.xlsx"`,
			headers:  []string{"Day", "Item", "Hindi", "Source", "Qty", "Value", "% of throughput"},
		},
		{
			name:     "sales",
			handler:  sales(d),
			target:   "/analytics/sales?from=2026-01-10&to=2026-01-10&export=xlsx",
			filename: `attachment; filename="sales-2026-01-10_2026-01-10.xlsx"`,
			// Sales slice by store and category.
			headers: []string{"Day", "Channel", "Store", "Category", "Item", "Qty", "Value"},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, tc.target, nil).WithContext(ctx)
			rec := httptest.NewRecorder()
			tc.handler(rec, req)

			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200; body: %s", rec.Code, rec.Body.String())
			}
			if ct := rec.Header().Get("Content-Type"); ct != xlsxContentType {
				t.Fatalf("Content-Type = %q, want %q", ct, xlsxContentType)
			}
			if cd := rec.Header().Get("Content-Disposition"); cd != tc.filename {
				t.Fatalf("Content-Disposition = %q, want %q", cd, tc.filename)
			}
			if rec.Body.Len() == 0 {
				t.Fatal("empty body")
			}

			f, err := excelize.OpenReader(bytes.NewReader(rec.Body.Bytes()))
			if err != nil {
				t.Fatalf("workbook does not open with excelize: %v", err)
			}
			defer f.Close()
			rows, err := f.GetRows(f.GetSheetName(0))
			if err != nil {
				t.Fatal(err)
			}
			if len(rows) < 2 {
				t.Fatalf("want header + >=1 data row, got %d rows", len(rows))
			}
			if got := rows[0]; !equalStrings(got, tc.headers) {
				t.Fatalf("header row = %v, want %v", got, tc.headers)
			}
			// Seeded data row is present and non-empty in its first cell.
			if rows[1][0] == "" {
				t.Fatalf("first data row looks empty: %v", rows[1])
			}
		})
	}
}

func equalStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// TestSalesLinesDrill checks that the sales drill-through reproduces the
// aggregate's arithmetic: the seed's cell is one grade-A dispatch line of 40kg
// at PO rate 20 with no returns, so the drill must report netQty 40 and value
// 800, and expose documents as a (here empty) array rather than null.
func TestSalesLinesDrill(t *testing.T) {
	pool := pgtest.Pool(t)
	ctx, _ := pgtest.NewTenant(t, pool)
	seedReports(t, ctx, pool)
	d := modules.Deps{Pool: pool}

	// The seed plants a single 'TOM' item; read its id back to drill it.
	tx, err := tenancy.Begin(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	var itemID uuid.UUID
	if err := tx.QueryRow(ctx, `SELECT id FROM items WHERE product_code = 'TOM'`).Scan(&itemID); err != nil {
		t.Fatal(err)
	}
	_ = tx.Rollback(ctx)

	target := "/analytics/sales/lines?date=2026-01-10&itemId=" + itemID.String() + "&store=S001"
	req := httptest.NewRequest(http.MethodGet, target, nil).WithContext(ctx)
	rec := httptest.NewRecorder()
	salesLines(d)(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body: %s", rec.Code, rec.Body.String())
	}

	var body struct {
		Lines []struct {
			VehicleNumber string `json:"vehicleNumber"`
			Grade         string `json:"grade"`
			NetQty        string `json:"netQty"`
			ReturnedQty   string `json:"returnedQty"`
			Rate          string `json:"rate"`
			Value         string `json:"value"`
		} `json:"lines"`
		Documents []any `json:"documents"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if body.Documents == nil {
		t.Error("documents serialized as null, want [] (frontend maps over it)")
	}
	if len(body.Lines) != 1 {
		t.Fatalf("want 1 drill line, got %d: %s", len(body.Lines), rec.Body.String())
	}
	l := body.Lines[0]
	if l.Grade != "A" || l.VehicleNumber != "MP20AB1234" {
		t.Errorf("line identity = %q/%q, want A/MP20AB1234", l.Grade, l.VehicleNumber)
	}
	if l.NetQty != "40" || l.ReturnedQty != "0" {
		t.Errorf("qty = net %q returned %q, want 40/0", l.NetQty, l.ReturnedQty)
	}
	if l.Rate != "20" || l.Value != "800" {
		t.Errorf("valuation = rate %q value %q, want 20/800", l.Rate, l.Value)
	}
}

// seedVendorWaste plants two vendors whose produce grades out at different
// reject rates for the same item: Clean Farm at 2% and Dirty Stall at 12%.
func seedVendorWaste(t *testing.T, ctx context.Context, pool *pgxpool.Pool) {
	t.Helper()
	tx, err := tenancy.Begin(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	exec := func(sql string, args ...any) {
		if _, err := tx.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("seed exec failed: %v\nSQL: %s", err, sql)
		}
	}
	itemID := uuid.New()
	exec(`INSERT INTO items (tenant_id, id, product_code, name_en, name_hi, base_uom) VALUES (current_tenant(), $1, 'TOM', 'Tomato', 'टमाटर', 'kg')`, itemID)

	seed := func(name string, gradeA, reject int) {
		vID, siID := uuid.New(), uuid.New()
		exec(`INSERT INTO vendors (tenant_id, id, name, type) VALUES (current_tenant(), $1, $2, 'mandi')`, vID, name)
		exec(`INSERT INTO stock_ins (tenant_id, id, fulfilment_date, vendor_id, item_id, qty, rate, status)
		      VALUES (current_tenant(), $1, '2026-01-10', $2, $3, 100, 20, 'confirmed')`, siID, vID, itemID)
		exec(`INSERT INTO grading_records (tenant_id, id, stock_in_id, item_id, grade_a_qty, grade_b_qty, reject_qty, status, graded_at)
		      VALUES (current_tenant(), $1, $2, $3, $4, 0, $5, 'active', '2026-01-10 09:00:00+00')`, uuid.New(), siID, itemID, gradeA, reject)
	}
	seed("Clean Farm", 98, 2)
	seed("Dirty Stall", 88, 12)

	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
}

// TestVendorWaste: the report ranks vendors by grading reject rate (highest
// first) and reports each vendor's waste percentage, driving the buying-screen
// buffer hint. Grading-only (packing waste is pooled, not vendor-traceable).
func TestVendorWaste(t *testing.T) {
	pool := pgtest.Pool(t)
	ctx, _ := pgtest.NewTenant(t, pool)
	seedVendorWaste(t, ctx, pool)
	d := modules.Deps{Pool: pool}

	req := httptest.NewRequest(http.MethodGet, "/analytics/vendor-waste", nil).WithContext(ctx)
	rec := httptest.NewRecorder()
	vendorWaste(d)(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body: %s", rec.Code, rec.Body.String())
	}
	var got struct {
		Vendors []struct {
			Vendor   string `json:"vendor"`
			WastePct string `json:"wastePct"`
		} `json:"vendors"`
		Items []struct {
			NameEn string `json:"nameEn"`
		} `json:"items"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode: %v; body: %s", err, rec.Body.String())
	}
	if len(got.Vendors) != 2 {
		t.Fatalf("want 2 vendors, got %d: %s", len(got.Vendors), rec.Body.String())
	}
	// Ordered by waste DESC: the 12% stall outranks the 2% farm.
	if got.Vendors[0].Vendor != "Dirty Stall" || got.Vendors[0].WastePct != "12" {
		t.Fatalf("row 0 = %+v, want {Dirty Stall 12}", got.Vendors[0])
	}
	if got.Vendors[1].Vendor != "Clean Farm" || got.Vendors[1].WastePct != "2" {
		t.Fatalf("row 1 = %+v, want {Clean Farm 2}", got.Vendors[1])
	}
	if len(got.Items) != 2 {
		t.Fatalf("want 2 vendor×item rows, got %d", len(got.Items))
	}
}

// seedTopItems plants two items whose ranking is unambiguous and whose
// numbers exercise the parts that are easy to get wrong: a short-filled item,
// a grade-B line at half rate, and a return that must come off the sold
// quantity.
//
//	Tomato — demanded 50, dispatched 40 grade A @ 20  -> sold 40, ₹800, fill 80%
//	Okra   — demanded 100, dispatched 30 grade A @ 10 less a 10 return
//	         -> sold 20, ₹200, fill 20%
func seedTopItems(t *testing.T, ctx context.Context, pool *pgxpool.Pool) {
	t.Helper()
	tx, err := tenancy.Begin(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)

	roleID, driverID := uuid.New(), uuid.New()
	channelID, storeID := uuid.New(), uuid.New()
	tomato, okra := uuid.New(), uuid.New()
	indentID, poID, dispatchID := uuid.New(), uuid.New(), uuid.New()
	okraLine, noteID := uuid.New(), uuid.New()

	exec := func(sql string, args ...any) {
		if _, err := tx.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("seed exec failed: %v\nSQL: %s", err, sql)
		}
	}

	exec(`INSERT INTO roles (tenant_id, id, name) VALUES (current_tenant(), $1, 'driver')`, roleID)
	exec(`INSERT INTO users (tenant_id, id, name, phone, role_id) VALUES (current_tenant(), $1, 'Driver', '9000000002', $2)`, driverID, roleID)
	exec(`INSERT INTO channels (tenant_id, id, name, code, id_scheme) VALUES (current_tenant(), $1, 'Blinkit', 'BLK', 'ean')`, channelID)
	exec(`INSERT INTO stores (tenant_id, id, channel_id, store_code) VALUES (current_tenant(), $1, $2, 'S001')`, storeID, channelID)
	exec(`INSERT INTO items (tenant_id, id, product_code, name_en, name_hi, base_uom) VALUES (current_tenant(), $1, 'TOM', 'Tomato', 'टमाटर', 'kg')`, tomato)
	exec(`INSERT INTO items (tenant_id, id, product_code, name_en, name_hi, base_uom) VALUES (current_tenant(), $1, 'OKR', 'Okra', 'भिंडी', 'kg')`, okra)

	exec(`INSERT INTO indents (tenant_id, id, channel_id, fulfilment_date, status)
	      VALUES (current_tenant(), $1, $2, '2026-01-10', 'active')`, indentID, channelID)
	exec(`INSERT INTO pos (tenant_id, id, indent_id, store_id, status)
	      VALUES (current_tenant(), $1, $2, $3, 'active')`, poID, indentID, storeID)
	exec(`INSERT INTO po_lines (tenant_id, id, po_id, item_id, channel_code, ordered_qty, base_qty, rate)
	      VALUES (current_tenant(), $1, $2, $3, 'BLK-TOM', 50, 50, 20)`, uuid.New(), poID, tomato)
	exec(`INSERT INTO po_lines (tenant_id, id, po_id, item_id, channel_code, ordered_qty, base_qty, rate)
	      VALUES (current_tenant(), $1, $2, $3, 'BLK-OKR', 100, 100, 10)`, uuid.New(), poID, okra)

	exec(`INSERT INTO dispatches (tenant_id, id, fulfilment_date, driver_user_id, vehicle_number, status)
	      VALUES (current_tenant(), $1, '2026-01-10', $2, 'MP20AB1234', 'confirmed')`, dispatchID, driverID)
	exec(`INSERT INTO dispatch_lines (tenant_id, id, dispatch_id, store_id, item_id, grade, qty)
	      VALUES (current_tenant(), $1, $2, $3, $4, 'A', 40)`, uuid.New(), dispatchID, storeID, tomato)
	exec(`INSERT INTO dispatch_lines (tenant_id, id, dispatch_id, store_id, item_id, grade, qty)
	      VALUES (current_tenant(), $1, $2, $3, $4, 'A', 30)`, okraLine, dispatchID, storeID, okra)

	// 10 of the okra came back, so only 20 count as sold.
	exec(`INSERT INTO rtv_notes (tenant_id, id, dispatch_id, store_id)
	      VALUES (current_tenant(), $1, $2, $3)`, noteID, dispatchID, storeID)
	exec(`INSERT INTO rtv_lines (tenant_id, id, rtv_note_id, dispatch_line_id, type, qty)
	      VALUES (current_tenant(), $1, $2, $3, 'not_sent', 10)`, uuid.New(), noteID, okraLine)

	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
}

type topItemRow struct {
	NameEn      string  `json:"nameEn"`
	DemandedQty string  `json:"demandedQty"`
	SoldQty     string  `json:"soldQty"`
	FillPct     *string `json:"fillPct"`
	Revenue     string  `json:"revenue"`
	Stores      int     `json:"stores"`
	OrderLines  int     `json:"orderLines"`
}

func fetchTopItems(t *testing.T, d modules.Deps, ctx context.Context, query string) []topItemRow {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, "/analytics/top-items"+query, nil).WithContext(ctx)
	rec := httptest.NewRecorder()
	topItems(d)(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body: %s", rec.Code, rec.Body.String())
	}
	var got struct {
		Rows []topItemRow `json:"rows"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode: %v; body: %s", err, rec.Body.String())
	}
	return got.Rows
}

func TestTopItemsRanksByRevenueNetOfReturns(t *testing.T) {
	pool := pgtest.Pool(t)
	ctx, _ := pgtest.NewTenant(t, pool)
	seedTopItems(t, ctx, pool)
	d := modules.Deps{Pool: pool}

	rows := fetchTopItems(t, d, ctx, "?from=2026-01-10&to=2026-01-10")
	if len(rows) != 2 {
		t.Fatalf("want 2 items, got %d: %+v", len(rows), rows)
	}

	tom := rows[0]
	if tom.NameEn != "Tomato" {
		t.Fatalf("want Tomato ranked first on revenue, got %+v", rows)
	}
	if tom.DemandedQty != "50" || tom.SoldQty != "40" || tom.Revenue != "800" {
		t.Errorf("tomato = %+v, want demanded 50 / sold 40 / revenue 800", tom)
	}
	if tom.FillPct == nil || *tom.FillPct != "80" {
		t.Errorf("tomato fill = %v, want 80", tom.FillPct)
	}
	if tom.Stores != 1 || tom.OrderLines != 1 {
		t.Errorf("tomato breadth = %d stores / %d lines, want 1/1", tom.Stores, tom.OrderLines)
	}

	okra := rows[1]
	// 30 dispatched less the 10 returned; the return must not be billed.
	if okra.NameEn != "Okra" || okra.SoldQty != "20" || okra.Revenue != "200" {
		t.Errorf("okra = %+v, want sold 20 / revenue 200 (net of the return)", okra)
	}
	if okra.FillPct == nil || *okra.FillPct != "20" {
		t.Errorf("okra fill = %v, want 20 — this is the short-supply signal", okra.FillPct)
	}
}

// A window with no activity must come back as an empty list, not null and not
// every item in the catalogue.
func TestTopItemsOutsideWindowIsEmpty(t *testing.T) {
	pool := pgtest.Pool(t)
	ctx, _ := pgtest.NewTenant(t, pool)
	seedTopItems(t, ctx, pool)
	d := modules.Deps{Pool: pool}

	if rows := fetchTopItems(t, d, ctx, "?from=2026-02-01&to=2026-02-28"); len(rows) != 0 {
		t.Fatalf("want no rows outside the window, got %+v", rows)
	}
}

func TestTopItemsLimitAndAllTime(t *testing.T) {
	pool := pgtest.Pool(t)
	ctx, _ := pgtest.NewTenant(t, pool)
	seedTopItems(t, ctx, pool)
	d := modules.Deps{Pool: pool}

	if rows := fetchTopItems(t, d, ctx, "?from=2026-01-10&to=2026-01-10&limit=1"); len(rows) != 1 {
		t.Fatalf("limit=1 should return the single best seller, got %d", len(rows))
	}

	// With no from/to the report is all-time (the admin's global "All time"
	// option), not a 400: it returns every item that had demand or sales.
	req := httptest.NewRequest(http.MethodGet, "/analytics/top-items", nil).WithContext(ctx)
	rec := httptest.NewRecorder()
	topItems(d)(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("missing from/to should be all-time (200), got %d", rec.Code)
	}
	if all := fetchTopItems(t, d, ctx, ""); len(all) == 0 {
		t.Fatal("all-time top-items should return rows across every seeded day")
	}
}

func TestTopItemsXLSXExport(t *testing.T) {
	pool := pgtest.Pool(t)
	ctx, _ := pgtest.NewTenant(t, pool)
	seedTopItems(t, ctx, pool)
	d := modules.Deps{Pool: pool}

	req := httptest.NewRequest(http.MethodGet,
		"/analytics/top-items?from=2026-01-10&to=2026-01-10&export=xlsx", nil).WithContext(ctx)
	rec := httptest.NewRecorder()
	topItems(d)(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); ct != xlsxContentType {
		t.Fatalf("content-type = %q", ct)
	}
	f, err := excelize.OpenReader(bytes.NewReader(rec.Body.Bytes()))
	if err != nil {
		t.Fatalf("not a readable workbook: %v", err)
	}
	defer f.Close()
	rows, err := f.GetRows(f.GetSheetName(0))
	if err != nil || len(rows) != 3 {
		t.Fatalf("want a header plus 2 items, got %d rows (%v)", len(rows), err)
	}
	if rows[1][0] != "Tomato" || rows[1][4] != "800" {
		t.Fatalf("first data row = %v, want Tomato with revenue 800", rows[1])
	}
}

// The pipeline is the dashboard's headline, so its stages must agree with the
// records they are derived from — a stage that silently reads zero looks
// identical to a day that has not started.
func TestDayPipelineStages(t *testing.T) {
	pool := pgtest.Pool(t)
	ctx, _ := pgtest.NewTenant(t, pool)
	seedReports(t, ctx, pool) // ordered 50, dispatched 40 on 2026-01-10
	d := modules.Deps{Pool: pool}

	req := httptest.NewRequest(http.MethodGet, "/analytics/day-pipeline?date=2026-01-10", nil).WithContext(ctx)
	rec := httptest.NewRecorder()
	dayPipeline(d)(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200; body: %s", rec.Code, rec.Body.String())
	}
	var got struct {
		Stages []struct {
			Key string  `json:"key"`
			Qty string  `json:"qty"`
			Pct *string `json:"pct"`
		} `json:"stages"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(got.Stages) != 5 {
		t.Fatalf("want 5 stages, got %d", len(got.Stages))
	}
	by := map[string]string{}
	pcts := map[string]*string{}
	for _, s := range got.Stages {
		by[s.Key] = s.Qty
		pcts[s.Key] = s.Pct
	}
	if by["ordered"] != "50" {
		t.Errorf("ordered = %s, want 50", by["ordered"])
	}
	if by["dispatched"] != "40" {
		t.Errorf("dispatched = %s, want 40", by["dispatched"])
	}
	// 40 of 50 dispatched — the number a supervisor reads as "80% out the door".
	if pcts["dispatched"] == nil || *pcts["dispatched"] != "80.0" {
		t.Errorf("dispatched pct = %v, want 80.0", pcts["dispatched"])
	}
	// Stages with no records must report 0, never omit themselves.
	if by["packed"] != "0" {
		t.Errorf("packed = %s, want 0", by["packed"])
	}
}

// A day with no indent must not divide by zero; percentages come back null so
// the client shows "—" rather than NaN.
func TestDayPipelineEmptyDay(t *testing.T) {
	pool := pgtest.Pool(t)
	ctx, _ := pgtest.NewTenant(t, pool)
	d := modules.Deps{Pool: pool}

	req := httptest.NewRequest(http.MethodGet, "/analytics/day-pipeline?date=2030-01-01", nil).WithContext(ctx)
	rec := httptest.NewRecorder()
	dayPipeline(d)(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	var got struct {
		Stages []struct {
			Qty string  `json:"qty"`
			Pct *string `json:"pct"`
		} `json:"stages"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &got)
	for _, s := range got.Stages {
		if s.Qty != "0" || s.Pct != nil {
			t.Fatalf("empty day should be 0 qty and null pct, got %+v", s)
		}
	}
}

func TestDayPipelineRequiresDate(t *testing.T) {
	pool := pgtest.Pool(t)
	ctx, _ := pgtest.NewTenant(t, pool)
	req := httptest.NewRequest(http.MethodGet, "/analytics/day-pipeline", nil).WithContext(ctx)
	rec := httptest.NewRecorder()
	dayPipeline(modules.Deps{Pool: pool})(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("missing date should be 400, got %d", rec.Code)
	}
}

// Waste is the figure most likely to be read as an accusation, so it has to
// be right: rejected quantity valued at what that produce actually cost, and
// attributed to the vendor it came from.
func TestDayPipelineMoney(t *testing.T) {
	pool := pgtest.Pool(t)
	ctx, _ := pgtest.NewTenant(t, pool)
	seedVendorWaste(t, ctx, pool)
	d := modules.Deps{Pool: pool}

	// seedVendorWaste books its stock-ins on 2026-01-10.
	req := httptest.NewRequest(http.MethodGet, "/analytics/day-pipeline?date=2026-01-10", nil).WithContext(ctx)
	rec := httptest.NewRecorder()
	dayPipeline(d)(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d; body: %s", rec.Code, rec.Body.String())
	}
	var got struct {
		Money struct {
			Spend      string `json:"spend"`
			WasteValue string `json:"wasteValue"`
			StockValue string `json:"stockValue"`
		} `json:"money"`
		Worst *struct {
			Name  string `json:"name"`
			Value string `json:"value"`
		} `json:"worstWasteVendor"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode: %v; body: %s", err, rec.Body.String())
	}
	// Every money field must be present and parseable, never omitted — a
	// missing figure renders as blank and reads as zero.
	for name, v := range map[string]string{
		"spend": got.Money.Spend, "wasteValue": got.Money.WasteValue,
		"stockValue": got.Money.StockValue,
	} {
		if v == "" {
			t.Errorf("%s is empty", name)
		}
	}
	if got.Money.WasteValue == "0.00" {
		t.Error("the seed rejects produce, so waste value must be above zero")
	}
	// Dirty Stall rejects 12% against Clean Farm's 2%, so it must be named.
	if got.Worst == nil {
		t.Fatal("a day with rejects must name the worst vendor")
	}
	if got.Worst.Name != "Dirty Stall" {
		t.Errorf("worst vendor = %q, want Dirty Stall", got.Worst.Name)
	}
}

// A clean day names no vendor rather than naming one with zero loss.
func TestDayPipelineNoWasteNamesNobody(t *testing.T) {
	pool := pgtest.Pool(t)
	ctx, _ := pgtest.NewTenant(t, pool)
	seedReports(t, ctx, pool)
	d := modules.Deps{Pool: pool}

	req := httptest.NewRequest(http.MethodGet, "/analytics/day-pipeline?date=2026-01-10", nil).WithContext(ctx)
	rec := httptest.NewRecorder()
	dayPipeline(d)(rec, req)
	var got map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &got)
	if _, named := got["worstWasteVendor"]; named {
		t.Error("no rejects on this day, so no vendor should be named")
	}
}
