package rtv

import (
	"bytes"
	"context"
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

// seedRTV plants an ordered PO, a confirmed dispatch line, and an RTV note
// with a damaged + a not-sent line so fill-rate and loss each return >=1 row
// for the fulfilment date 2026-01-10. All inserts go through tenancy.Begin so
// the non-superuser test role writes under active RLS.
func seedRTV(t *testing.T, ctx context.Context, pool *pgxpool.Pool) {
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
	indentID := uuid.New()
	poID := uuid.New()
	dispatchID := uuid.New()
	dispatchLineID := uuid.New()
	noteID := uuid.New()

	exec := func(sql string, args ...any) {
		if _, err := tx.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("seed exec failed: %v\nSQL: %s", err, sql)
		}
	}

	exec(`INSERT INTO roles (tenant_id, id, name) VALUES (current_tenant(), $1, 'driver')`, roleID)
	exec(`INSERT INTO users (tenant_id, id, name, phone, role_id) VALUES (current_tenant(), $1, 'Driver', '9000000002', $2)`, driverID, roleID)
	exec(`INSERT INTO channels (tenant_id, id, name, code, id_scheme) VALUES (current_tenant(), $1, 'Blinkit', 'BLK', 'ean')`, channelID)
	exec(`INSERT INTO stores (tenant_id, id, channel_id, store_code) VALUES (current_tenant(), $1, $2, 'S001')`, storeID, channelID)
	exec(`INSERT INTO items (tenant_id, id, product_code, name_en, name_hi, base_uom) VALUES (current_tenant(), $1, 'TOM', 'Tomato', 'टमाटर', 'kg')`, itemID)

	// ordered vs dispatched drives fill-rate; the PO rate values the loss.
	exec(`INSERT INTO indents (tenant_id, id, channel_id, fulfilment_date, status)
	      VALUES (current_tenant(), $1, $2, '2026-01-10', 'active')`, indentID, channelID)
	exec(`INSERT INTO pos (tenant_id, id, indent_id, store_id, status)
	      VALUES (current_tenant(), $1, $2, $3, 'active')`, poID, indentID, storeID)
	exec(`INSERT INTO po_lines (tenant_id, id, po_id, item_id, channel_code, ordered_qty, base_qty, rate)
	      VALUES (current_tenant(), $1, $2, $3, 'BLK', 50, 50, 20)`, uuid.New(), poID, itemID)
	exec(`INSERT INTO dispatches (tenant_id, id, fulfilment_date, driver_user_id, vehicle_number, status)
	      VALUES (current_tenant(), $1, '2026-01-10', $2, 'MP20AB1234', 'confirmed')`, dispatchID, driverID)
	exec(`INSERT INTO dispatch_lines (tenant_id, id, dispatch_id, store_id, item_id, grade, qty)
	      VALUES (current_tenant(), $1, $2, $3, $4, 'A', 50)`, dispatchLineID, dispatchID, storeID, itemID)

	// an RTV note with a damaged line (loss) and a not-sent line (undelivered).
	exec(`INSERT INTO rtv_notes (tenant_id, id, dispatch_id, store_id, source, created_by)
	      VALUES (current_tenant(), $1, $2, $3, 'driver', $4)`, noteID, dispatchID, storeID, driverID)
	exec(`INSERT INTO rtv_lines (tenant_id, id, rtv_note_id, dispatch_line_id, type, reason_code, qty, loss_value)
	      VALUES (current_tenant(), $1, $2, $3, 'damaged', 'quality', 5, 100)`, uuid.New(), noteID, dispatchLineID)
	exec(`INSERT INTO rtv_lines (tenant_id, id, rtv_note_id, dispatch_line_id, type, reason_code, qty, loss_value)
	      VALUES (current_tenant(), $1, $2, $3, 'not_sent', '', 3, 60)`, uuid.New(), noteID, dispatchLineID)

	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
}

func TestRTVReportXLSXExports(t *testing.T) {
	pool := pgtest.Pool(t)
	ctx, _ := pgtest.NewTenant(t, pool)
	seedRTV(t, ctx, pool)
	d := modules.Deps{Pool: pool}

	cases := []struct {
		name     string
		handler  http.HandlerFunc
		target   string
		filename string
		headers  []string
	}{
		{
			name:     "fill-rate",
			handler:  fillRate(d),
			target:   "/analytics/fill-rate?date=2026-01-10&export=xlsx",
			filename: `attachment; filename="fill-rate-2026-01-10.xlsx"`,
			// Item joined the grain when fill rate moved to item x store x channel.
			headers: []string{"Channel", "Store", "Item", "Ordered", "Delivered", "Fill %"},
		},
		{
			name:     "loss",
			handler:  lossReport(d),
			target:   "/loss?date=2026-01-10&export=xlsx",
			filename: `attachment; filename="loss-2026-01-10.xlsx"`,
			// Loss is reported per item within a channel, not per channel alone.
			headers: []string{"Channel", "Item", "Damage Loss", "Not-Sent Value"},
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
