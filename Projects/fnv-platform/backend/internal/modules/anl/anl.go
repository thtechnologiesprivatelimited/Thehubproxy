// Package anl implements the M15 report backbone: the item-wise wastage
// table split by source with valuation (FR-ANL-03) and sales analytics by
// day, channel, and item (FR-ANL-01). Loss and fill rate live in rtv. Each
// report has an XLSX export reached with ?export=xlsx, mirroring pur's
// purchase-list export: same route, same RBAC, same tenant scope, and the
// rows are the exact strings the JSON view already serialises (money is
// NUMERIC(14,2), quantities NUMERIC(14,3), both trimmed server-side).
package anl

import (
	"database/sql"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/xuri/excelize/v2"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

// wantsXLSX reports whether the caller asked for the spreadsheet variant,
// matching pur's ?export=xlsx convention (FR-ANL-04 report export).
func wantsXLSX(r *http.Request) bool { return r.URL.Query().Get("export") == "xlsx" }

// writeXLSX streams a single-sheet workbook to the client with the header row
// and string cells the JSON report already produces, so a spreadsheet cell is
// byte-for-byte the JSON value. Filename is "<report>-<range>.xlsx".
func writeXLSX(w http.ResponseWriter, report, rangeLabel string, headers []string, rows [][]string) {
	f := excelize.NewFile()
	defer f.Close()
	sheet := f.GetSheetName(0)
	for i, h := range headers {
		cell, _ := excelize.CoordinatesToCellName(i+1, 1)
		_ = f.SetCellValue(sheet, cell, h)
	}
	for rowIdx, row := range rows {
		for colIdx, v := range row {
			cell, _ := excelize.CoordinatesToCellName(colIdx+1, rowIdx+2)
			_ = f.SetCellValue(sheet, cell, v)
		}
	}
	w.Header().Set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
	w.Header().Set("Content-Disposition", `attachment; filename="`+report+`-`+rangeLabel+`.xlsx"`)
	w.WriteHeader(http.StatusOK)
	_ = f.Write(w)
}

func Register(reg *httpapi.Registrar, d modules.Deps) {
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/analytics/wastage", Module: rbac.ANL, Need: rbac.Read, Handler: wastage(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/analytics/sales", Module: rbac.ANL, Need: rbac.Read, Handler: sales(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/analytics/count-variance", Module: rbac.ANL, Need: rbac.Read, Handler: countVariance(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/analytics/stock-valuation", Module: rbac.ANL, Need: rbac.Read, Handler: stockValuation(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/analytics/vendor-waste", Module: rbac.ANL, Need: rbac.Read, Handler: vendorWaste(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/analytics/top-items", Module: rbac.ANL, Need: rbac.Read, Handler: topItems(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/analytics/day-pipeline", Module: rbac.ANL, Need: rbac.Read, Handler: dayPipeline(d)})
	// The same day told in TIMES rather than quantities — when each stage began
	// and ended, and how long each trip took. Separate from day-pipeline on
	// purpose: the dashboard depends on that shape, and "are we behind?" is a
	// different question from "did we buy enough?". See dayprogress.go.
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/analytics/day-progress", Module: rbac.ANL, Need: rbac.Read, Handler: dayProgress(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/analytics/sales/lines", Module: rbac.ANL, Need: rbac.Read, Handler: salesLines(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/analytics/wastage/lines", Module: rbac.ANL, Need: rbac.Read, Handler: wastageLines(d)})
	// GRN reconciliation: upload the marketplace GRN + our dispatch, get the
	// fulfilment/returns/P&L insight. See reconcile.go.
	RegisterReconcile(reg, d)
}

// dayPipeline reports how far the day's work has travelled, stage by stage.
//
// The warehouse runs one pipeline a day — ordered, bought, graded, packed,
// dispatched — and the question that matters at a glance is not any single
// number but where it has stalled. Answering that from the client would mean
// five round trips and summing in JavaScript; one query keeps the stages
// mutually consistent and lets the mobile app reuse it.
//
// Every stage is in the items' base UOM and is a SUM across items, so it is a
// progress signal, not an accounting figure: an item bought in excess inflates
// "bought" without meaning the day is ahead. The percentages are against
// ordered, which is the only stage that represents committed demand.
func dayPipeline(d modules.Deps) http.HandlerFunc {
	type stage struct {
		Key   string `json:"key"`
		Label string `json:"label"`
		Qty   string `json:"qty"`
		// Percent of ordered, or null when nothing was ordered.
		Pct *string `json:"pct"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		date := r.URL.Query().Get("date")
		if _, err := time.Parse("2006-01-02", date); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "date must be yyyy-mm-dd")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "pipeline failed")
			return
		}
		defer tx.Rollback(r.Context())

		var ordered, bought, graded, packed, dispatched, rejected float64
		var spend, wasteValue, stockValue float64
		err = tx.QueryRow(r.Context(), `
			SELECT
			  COALESCE((SELECT SUM(to_item_unit(pl.base_qty, pl.purchase_uom, itu.base_uom, itu.uom_conversions)) FROM po_lines pl
			     JOIN pos p ON p.tenant_id = pl.tenant_id AND p.id = pl.po_id AND p.status = 'active'
			     JOIN indents i ON i.tenant_id = pl.tenant_id AND i.id = p.indent_id AND i.status = 'active'
			     JOIN items itu ON itu.tenant_id = pl.tenant_id AND itu.id = pl.item_id
			     WHERE pl.tenant_id = current_tenant() AND i.fulfilment_date = $1::date), 0),
			  COALESCE((SELECT SUM(pl.qty) FROM purchase_lines pl
			     JOIN purchases p ON p.tenant_id = pl.tenant_id AND p.id = pl.purchase_id AND p.status = 'active'
			     WHERE pl.tenant_id = current_tenant() AND p.fulfilment_date = $1::date), 0),
			  COALESCE((SELECT SUM(g.grade_a_qty + g.grade_b_qty) FROM grading_records g
			     JOIN stock_ins si ON si.tenant_id = g.tenant_id AND si.id = g.stock_in_id
			     WHERE g.tenant_id = current_tenant() AND g.status <> 'corrected'
			       AND si.fulfilment_date = $1::date), 0),
			  COALESCE((SELECT SUM(pr.good_qty) FROM packing_records pr
			     JOIN work_order_lines l ON l.tenant_id = pr.tenant_id AND l.id = pr.work_order_line_id
			     JOIN work_orders wo ON wo.tenant_id = l.tenant_id AND wo.id = l.work_order_id
			     WHERE pr.tenant_id = current_tenant() AND wo.status <> 'cancelled'
			       AND wo.fulfilment_date = $1::date), 0),
			  COALESCE((SELECT SUM(dl.qty) FROM dispatch_lines dl
			     JOIN dispatches ds ON ds.tenant_id = dl.tenant_id AND ds.id = dl.dispatch_id
			     WHERE dl.tenant_id = current_tenant() AND ds.status = 'confirmed'
			       AND ds.fulfilment_date = $1::date), 0),
			  COALESCE((SELECT SUM(g.reject_qty) FROM grading_records g
			     JOIN stock_ins si ON si.tenant_id = g.tenant_id AND si.id = g.stock_in_id
			     WHERE g.tenant_id = current_tenant() AND g.status <> 'corrected'
			       AND si.fulfilment_date = $1::date), 0),
			  -- What the day's buying actually cost.
			  COALESCE((SELECT SUM(pl.qty * pl.rate) FROM purchase_lines pl
			     JOIN purchases p ON p.tenant_id = pl.tenant_id AND p.id = pl.purchase_id
			       AND p.status = 'active'
			     WHERE pl.tenant_id = current_tenant() AND p.fulfilment_date = $1::date), 0),
			  -- Produce paid for and thrown away, valued at what it cost on the
			  -- day it arrived. Rejecting 40kg of tomato and 40kg of pomegranate
			  -- are not the same event, and only the rupee figure says so.
			  COALESCE((SELECT SUM(g.reject_qty * si.rate) FROM grading_records g
			     JOIN stock_ins si ON si.tenant_id = g.tenant_id AND si.id = g.stock_in_id
			     WHERE g.tenant_id = current_tenant() AND g.status <> 'corrected'
			       AND si.fulfilment_date = $1::date), 0),
			  -- Capital sitting in the building right now. Not day-scoped: stock
			  -- is a running balance, not a thing that happens on a date.
			  COALESCE((SELECT SUM(la.cached_balance * COALESCE(rt.avg_rate, 0))
			     FROM ledger_accounts la
			     JOIN items it ON it.tenant_id = la.tenant_id
			       AND it.id::text = split_part(la.key, '/', 1)
			     LEFT JOIN (SELECT item_id, SUM(qty * rate) / NULLIF(SUM(qty), 0) AS avg_rate
			                FROM stock_ins WHERE tenant_id = current_tenant()
			                  AND status = 'confirmed' GROUP BY item_id) rt
			       ON rt.item_id = it.id
			     WHERE la.tenant_id = current_tenant() AND la.kind = 'stock_item'
			       AND la.cached_balance > 0), 0)`,
			date).Scan(&ordered, &bought, &graded, &packed, &dispatched, &rejected,
			&spend, &wasteValue, &stockValue)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "pipeline failed")
			return
		}

		pct := func(v float64) *string {
			if ordered <= 0 {
				return nil
			}
			s := strconv.FormatFloat(100*v/ordered, 'f', 1, 64)
			return &s
		}
		num := func(v float64) string { return strconv.FormatFloat(v, 'f', -1, 64) }
		stages := []stage{
			{"ordered", "Ordered", num(ordered), pct(ordered)},
			{"bought", "Bought", num(bought), pct(bought)},
			{"graded", "Graded", num(graded), pct(graded)},
			{"packed", "Packed", num(packed), pct(packed)},
			{"dispatched", "Dispatched", num(dispatched), pct(dispatched)},
		}
		// Name the vendor whose rejects cost the most today. A rupee figure
		// alone tells an owner they lost money; the vendor tells them who to
		// call about it, which is the only part they can act on before the
		// next buy.
		var worstVendor *string
		var worstValue float64
		var wv, wvName sql.NullString
		var wvVal sql.NullFloat64
		if err := tx.QueryRow(r.Context(), `
			SELECT v.id::text, v.name, SUM(g.reject_qty * si.rate) AS lost
			FROM grading_records g
			JOIN stock_ins si ON si.tenant_id = g.tenant_id AND si.id = g.stock_in_id
			JOIN vendors v ON v.tenant_id = si.tenant_id AND v.id = si.vendor_id
			WHERE g.tenant_id = current_tenant() AND g.status <> 'corrected'
			  AND si.fulfilment_date = $1::date AND g.reject_qty > 0
			GROUP BY v.id, v.name
			ORDER BY lost DESC
			LIMIT 1`, date).Scan(&wv, &wvName, &wvVal); err == nil && wvName.Valid {
			n := wvName.String
			worstVendor = &n
			worstValue = wvVal.Float64
		}
		_ = wv

		money := map[string]string{
			"spend":      strconv.FormatFloat(spend, 'f', 2, 64),
			"wasteValue": strconv.FormatFloat(wasteValue, 'f', 2, 64),
			"stockValue": strconv.FormatFloat(stockValue, 'f', 2, 64),
		}
		out := map[string]any{
			"date": date, "stages": stages, "rejected": num(rejected), "money": money,
		}
		if worstVendor != nil {
			out["worstWasteVendor"] = map[string]string{
				"name": *worstVendor, "value": strconv.FormatFloat(worstValue, 'f', 2, 64),
			}
		}
		httpapi.WriteJSON(w, http.StatusOK, out)
	}
}

// topItems ranks what actually sells, and sets it against what was asked for.
//
// Demand and sales are deliberately reported side by side: an item can rank
// high on demand and still be losing money to short supply, and that gap —
// not the sales figure on its own — is what changes a buying decision. Fill %
// is sold ÷ demanded, so it can exceed 100 when more was dispatched than the
// indent asked for; that is reported honestly rather than clamped.
//
// The returns and rate handling mirrors the sales report exactly (grade B at
// half rate, net of RTV), so the two reports reconcile.
func topItems(d modules.Deps) http.HandlerFunc {
	type row struct {
		ItemID      uuid.UUID `json:"itemId"`
		NameEn      string    `json:"nameEn"`
		DemandedQty string    `json:"demandedQty"`
		SoldQty     string    `json:"soldQty"`
		FillPct     *string   `json:"fillPct"`
		Revenue     string    `json:"revenue"`
		Stores      int       `json:"stores"`
		OrderLines  int       `json:"orderLines"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		f := modules.ParseDateFilter(r)
		store := r.URL.Query().Get("store")
		channel := r.URL.Query().Get("channel")
		limit := 25
		if raw := r.URL.Query().Get("limit"); raw != "" {
			if n, err := strconv.Atoi(raw); err == nil && n > 0 && n <= 500 {
				limit = n
			}
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "top-items report failed")
			return
		}
		defer tx.Rollback(r.Context())

		rows, err := tx.Query(r.Context(), `
			WITH returns AS (
				-- Every return type. Correct for REVENUE: damaged goods come back
				-- and are not paid for.
				SELECT rl.dispatch_line_id, SUM(rl.qty) AS qty
				FROM rtv_lines rl
				WHERE rl.tenant_id = current_tenant()
				GROUP BY rl.dispatch_line_id
			), undelivered AS (
				-- FR-RTV-11 fill rate counts only what never reached the shelf:
				-- not_sent and gate_rejected. Damaged stock WAS delivered, so
				-- netting it here too made this page report a different Fill %
				-- than the fill-rate report for the very same item.
				SELECT rl.dispatch_line_id, SUM(rl.qty) AS qty
				FROM rtv_lines rl
				WHERE rl.tenant_id = current_tenant()
				  AND rl.type IN ('not_sent', 'gate_rejected')
				GROUP BY rl.dispatch_line_id
			), po_rates AS (
				-- Same fallback as the sales report: the order's rate when stated,
				-- else the agreed channel price. Without it a marketplace that
				-- sends no supply rate reports every sale at zero revenue.
				SELECT p.store_id, pl.item_id, ind.fulfilment_date,
				       COALESCE(MAX(pl.rate), MAX(icl.channel_price)) AS rate,
				       -- The rate is quoted per ORDER PACK; dispatch_lines.qty is in
				       -- BASE units. Carrying the pack size with the rate is what lets
				       -- the two be multiplied at all (same fix as inv/basis.go).
				       NULLIF(MAX(COALESCE(icl.pack_qty, 1)), 0) AS pack_qty
				FROM po_lines pl
				JOIN pos p ON p.tenant_id = pl.tenant_id AND p.id = pl.po_id AND p.status = 'active'
				JOIN indents ind ON ind.tenant_id = pl.tenant_id AND ind.id = p.indent_id AND ind.status = 'active'
				JOIN stores st ON st.tenant_id = p.tenant_id AND st.id = p.store_id
				LEFT JOIN item_channel_links icl
				       ON icl.tenant_id = pl.tenant_id AND icl.item_id = pl.item_id
				      AND icl.channel_id = st.channel_id AND icl.status = 'active'
				WHERE pl.tenant_id = current_tenant()
				GROUP BY p.store_id, pl.item_id, ind.fulfilment_date
			), demand AS (
				SELECT pl.item_id,
				       SUM(to_item_unit(pl.base_qty, pl.purchase_uom, itu.base_uom, itu.uom_conversions)) AS qty,
				       COUNT(*) AS lines,
				       COUNT(DISTINCT p.store_id) AS stores
				FROM po_lines pl
				JOIN pos p ON p.tenant_id = pl.tenant_id AND p.id = pl.po_id AND p.status = 'active'
				JOIN indents ind ON ind.tenant_id = pl.tenant_id AND ind.id = p.indent_id AND ind.status = 'active'
				JOIN items itu ON itu.tenant_id = pl.tenant_id AND itu.id = pl.item_id
					JOIN stores dst ON dst.tenant_id = p.tenant_id AND dst.id = p.store_id
					JOIN channels dc ON dc.tenant_id = dst.tenant_id AND dc.id = dst.channel_id
				WHERE pl.tenant_id = current_tenant()
				  AND ($1 = '' OR ind.fulfilment_date >= $1::date) AND ($2 = '' OR ind.fulfilment_date <= $2::date)
					  AND ($4 = '' OR dst.store_code = $4) AND ($5 = '' OR dc.code = $5)
				GROUP BY pl.item_id
			), sold AS (
				SELECT dl.item_id,
				       SUM(GREATEST(dl.qty - COALESCE(ret.qty, 0), 0)) AS qty,
				       -- Fill rate measures delivery, not payment: net only the
				       -- never-delivered types (FR-RTV-11).
				       SUM(GREATEST(dl.qty - COALESCE(und.qty, 0), 0)) AS delivered,
				       SUM(
				           GREATEST(dl.qty - COALESCE(ret.qty, 0), 0) *
				           COALESCE(pr.rate, 0) / COALESCE(pr.pack_qty, 1) * CASE WHEN dl.grade = 'B' THEN 0.5 ELSE 1 END
				       ) AS value
				FROM dispatch_lines dl
				JOIN dispatches dsp ON dsp.tenant_id = dl.tenant_id AND dsp.id = dl.dispatch_id
				     AND dsp.status = 'confirmed'
				LEFT JOIN returns ret ON ret.dispatch_line_id = dl.id
				LEFT JOIN undelivered und ON und.dispatch_line_id = dl.id
				LEFT JOIN po_rates pr ON pr.store_id = dl.store_id AND pr.item_id = dl.item_id
				     AND pr.fulfilment_date = dsp.fulfilment_date
					JOIN stores sst ON sst.tenant_id = dl.tenant_id AND sst.id = dl.store_id
					JOIN channels sc ON sc.tenant_id = sst.tenant_id AND sc.id = sst.channel_id
				WHERE dl.tenant_id = current_tenant()
				  AND ($1 = '' OR dsp.fulfilment_date >= $1::date) AND ($2 = '' OR dsp.fulfilment_date <= $2::date)
					  AND ($4 = '' OR sst.store_code = $4) AND ($5 = '' OR sc.code = $5)
				GROUP BY dl.item_id
			)
			SELECT i.id, i.name_en,
			       trim_scale(COALESCE(d.qty, 0))::text,
			       trim_scale(COALESCE(s.qty, 0))::text,
			       CASE WHEN COALESCE(d.qty, 0) = 0 THEN NULL
			            ELSE trim_scale(ROUND(100.0 * COALESCE(s.delivered, 0) / d.qty, 2))::text END,
			       trim_scale(ROUND(COALESCE(s.value, 0), 2))::text,
			       COALESCE(d.stores, 0)::int, COALESCE(d.lines, 0)::int
			FROM items i
			LEFT JOIN demand d ON d.item_id = i.id
			LEFT JOIN sold s ON s.item_id = i.id
			WHERE i.tenant_id = current_tenant()
			  AND (d.item_id IS NOT NULL OR s.item_id IS NOT NULL)
			ORDER BY COALESCE(s.value, 0) DESC, COALESCE(d.qty, 0) DESC, i.name_en
			LIMIT $3`, f.From, f.To, limit, store, channel)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "top-items report failed")
			return
		}
		defer rows.Close()
		out := []row{}
		for rows.Next() {
			var v row
			if err := rows.Scan(&v.ItemID, &v.NameEn, &v.DemandedQty, &v.SoldQty,
				&v.FillPct, &v.Revenue, &v.Stores, &v.OrderLines); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "top-items report failed")
				return
			}
			out = append(out, v)
		}
		if rows.Err() != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "top-items report failed")
			return
		}

		if wantsXLSX(r) {
			xlsx := make([][]string, len(out))
			for i, v := range out {
				fill := ""
				if v.FillPct != nil {
					fill = *v.FillPct
				}
				xlsx[i] = []string{
					v.NameEn, v.DemandedQty, v.SoldQty, fill, v.Revenue,
					strconv.Itoa(v.Stores), strconv.Itoa(v.OrderLines),
				}
			}
			writeXLSX(w, "top-items", f.From+"_"+f.To,
				[]string{"Item", "Demanded", "Sold", "Fill %", "Revenue", "Stores", "Order lines"}, xlsx)
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"rows": out})
	}
}

// itemFilterIDs parses ?items=uuid,uuid into a slice used to narrow a report to
// specific items (FR-ANL-06). Returns nil when absent, so the SQL predicate
// ($n::uuid[] IS NULL OR item_id = ANY($n)) is a no-op. Invalid ids are dropped.
func itemFilterIDs(r *http.Request) []uuid.UUID {
	raw := r.URL.Query().Get("items")
	if raw == "" {
		return nil
	}
	var out []uuid.UUID
	for _, s := range strings.Split(raw, ",") {
		if id, err := uuid.Parse(strings.TrimSpace(s)); err == nil {
			out = append(out, id)
		}
	}
	return out
}

// wastage: per item per day per source (grading, packing, rtv), quantity and
// value at the item's weighted-average purchase rate in the window
// (FR-STK-10 valuation basis), plus each row's wastage as a percentage of the
// item's throughput (received quantity) over the window (FR-ANL-03).
func wastage(d modules.Deps) http.HandlerFunc {
	type row struct {
		Day           string    `json:"day"`
		ItemID        uuid.UUID `json:"itemId"`
		NameEn        string    `json:"nameEn"`
		NameHi        string    `json:"nameHi"`
		Source        string    `json:"source"`
		Qty           string    `json:"qty"`
		Value         string    `json:"value"`
		PctThroughput *string   `json:"pctOfThroughput"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		f := modules.ParseDateFilter(r)
		items := itemFilterIDs(r)
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "wastage report failed")
			return
		}
		defer tx.Rollback(r.Context())

		rows, err := tx.Query(r.Context(), `
			WITH rates AS (
				SELECT item_id, SUM(qty * rate) / NULLIF(SUM(qty), 0) AS avg_rate
				FROM stock_ins
				WHERE tenant_id = current_tenant() AND status = 'confirmed'
				GROUP BY item_id
			), throughput AS (
				SELECT item_id, SUM(qty) AS received
				FROM stock_ins
				WHERE tenant_id = current_tenant() AND status = 'confirmed'
				  AND ($1 = '' OR fulfilment_date >= $1::date) AND ($2 = '' OR fulfilment_date <= $2::date)
				GROUP BY item_id
			)
			SELECT wr.ts::date::text, wr.item_id, i.name_en, i.name_hi, wr.source,
			       trim_scale(SUM(wr.qty))::text,
			       trim_scale(ROUND(SUM(wr.qty) * COALESCE(rt.avg_rate, 0), 2))::text,
			       trim_scale(ROUND(SUM(wr.qty) / NULLIF(tp.received, 0) * 100, 2))::text
			FROM wastage_records wr
			JOIN items i ON i.tenant_id = wr.tenant_id AND i.id = wr.item_id
			LEFT JOIN rates rt ON rt.item_id = wr.item_id
			LEFT JOIN throughput tp ON tp.item_id = wr.item_id
			WHERE wr.tenant_id = current_tenant()
			  AND ($1 = '' OR wr.ts >= $1::date) AND ($2 = '' OR wr.ts < $2::date + interval '1 day')
			  AND wr.qty > 0
			  AND ($3::uuid[] IS NULL OR wr.item_id = ANY($3))
			GROUP BY wr.ts::date, wr.item_id, i.name_en, i.name_hi, wr.source, rt.avg_rate, tp.received
			ORDER BY wr.ts::date DESC, i.name_en, wr.source`, f.From, f.To, items)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "wastage report failed")
			return
		}
		defer rows.Close()
		out := []row{}
		for rows.Next() {
			var v row
			if err := rows.Scan(&v.Day, &v.ItemID, &v.NameEn, &v.NameHi, &v.Source, &v.Qty, &v.Value, &v.PctThroughput); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "wastage report failed")
				return
			}
			out = append(out, v)
		}
		if wantsXLSX(r) {
			rows := make([][]string, len(out))
			for i, v := range out {
				pct := ""
				if v.PctThroughput != nil {
					pct = *v.PctThroughput
				}
				rows[i] = []string{v.Day, v.NameEn, v.NameHi, v.Source, v.Qty, v.Value, pct}
			}
			writeXLSX(w, "wastage", f.From+"_"+f.To,
				[]string{"Day", "Item", "Hindi", "Source", "Qty", "Value", "% of throughput"}, rows)
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"from": f.From, "to": f.To, "rows": out})
	}
}

// wastageLines is the drill-through behind one wastage aggregate cell
// (FR-ANL-07): the individual wastage_records for a day + item (optionally one
// source) with the document each came from — the grading record and its
// grader, the packing record with its packer and reason, or the RTV line with
// its type, reason and store. Valuation reuses the aggregate's rates CTE
// verbatim, so Σ(line value) equals the cell the user clicked.
func wastageLines(d modules.Deps) http.HandlerFunc {
	type line struct {
		ID        uuid.UUID  `json:"id"`
		Ts        time.Time  `json:"ts"`
		Source    string     `json:"source"`
		Qty       string     `json:"qty"`
		Value     string     `json:"value"`
		MediaID   *uuid.UUID `json:"mediaId"`
		RefID     uuid.UUID  `json:"refId"`
		Actor     string     `json:"actor"`
		Reason    string     `json:"reason"`
		RtvType   string     `json:"rtvType"`
		StoreCode string     `json:"storeCode"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		date := r.URL.Query().Get("date")
		if _, err := time.Parse("2006-01-02", date); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "date must be yyyy-mm-dd")
			return
		}
		itemID, err := uuid.Parse(r.URL.Query().Get("itemId"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "itemId must be a uuid")
			return
		}
		// Optional: the aggregate is grouped by source, so a cell click carries it.
		source := r.URL.Query().Get("source")

		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "wastage drill failed")
			return
		}
		defer tx.Rollback(r.Context())

		rows, err := tx.Query(r.Context(), `
			WITH rates AS (
				SELECT item_id, SUM(qty * rate) / NULLIF(SUM(qty), 0) AS avg_rate
				FROM stock_ins
				WHERE tenant_id = current_tenant() AND status = 'confirmed'
				GROUP BY item_id
			)
			SELECT wr.id, wr.ts, wr.source, trim_scale(wr.qty)::text,
			       trim_scale(ROUND(wr.qty * COALESCE(rt.avg_rate, 0), 2))::text,
			       wr.media_id, wr.ref_id,
			       COALESCE(gu.name, pu.name, ''),
			       COALESCE(pr.reason_code, rl.reason_code, ''),
			       COALESCE(rl.type, ''),
			       COALESCE(s.store_code, '')
			FROM wastage_records wr
			LEFT JOIN rates rt ON rt.item_id = wr.item_id
			LEFT JOIN grading_records gr ON wr.source = 'grading' AND gr.tenant_id = wr.tenant_id AND gr.id = wr.ref_id
			LEFT JOIN users gu ON gu.tenant_id = gr.tenant_id AND gu.id = gr.grader_id
			LEFT JOIN packing_records pr ON wr.source = 'packing' AND pr.tenant_id = wr.tenant_id AND pr.id = wr.ref_id
			LEFT JOIN users pu ON pu.tenant_id = pr.tenant_id AND pu.id = pr.packer_id
			LEFT JOIN rtv_lines rl ON wr.source = 'rtv' AND rl.tenant_id = wr.tenant_id AND rl.id = wr.ref_id
			LEFT JOIN dispatch_lines dl ON dl.tenant_id = rl.tenant_id AND dl.id = rl.dispatch_line_id
			LEFT JOIN stores s ON s.tenant_id = dl.tenant_id AND s.id = dl.store_id
			WHERE wr.tenant_id = current_tenant()
			  AND wr.item_id = $1
			  AND wr.ts >= $2::date AND wr.ts < $2::date + interval '1 day'
			  AND wr.qty > 0
			  AND ($3 = '' OR wr.source = $3)
			ORDER BY wr.ts`, itemID, date, source)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "wastage drill failed")
			return
		}
		defer rows.Close()
		out := []line{}
		for rows.Next() {
			var l line
			// 11 targets for the 11 selected columns.
			if err := rows.Scan(&l.ID, &l.Ts, &l.Source, &l.Qty, &l.Value, &l.MediaID, &l.RefID,
				&l.Actor, &l.Reason, &l.RtvType, &l.StoreCode); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "wastage drill failed")
				return
			}
			out = append(out, l)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"date": date, "lines": out})
	}
}

// countVariance: per day, item, and grade — the net physical-count variance
// (Σ of the posted delta from stock counts, FR-STK-12) and its value at the
// item's weighted-average purchase rate (FR-STK-10 basis, the same rates CTE
// as wastage). A negative variance is shrinkage (a loss); positive is found
// stock. This is the M15 figure TC-STK-11 opens after a count.
func countVariance(d modules.Deps) http.HandlerFunc {
	type row struct {
		Day      string    `json:"day"`
		ItemID   uuid.UUID `json:"itemId"`
		NameEn   string    `json:"nameEn"`
		NameHi   string    `json:"nameHi"`
		Grade    string    `json:"grade"`
		Variance string    `json:"variance"`
		Value    string    `json:"value"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		f := modules.ParseDateFilter(r)
		items := itemFilterIDs(r)
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "count-variance report failed")
			return
		}
		defer tx.Rollback(r.Context())

		rows, err := tx.Query(r.Context(), `
			WITH rates AS (
				SELECT item_id, SUM(qty * rate) / NULLIF(SUM(qty), 0) AS avg_rate
				FROM stock_ins
				WHERE tenant_id = current_tenant() AND status = 'confirmed'
				GROUP BY item_id
			)
			SELECT sa.created_at::date::text, sa.item_id, i.name_en, i.name_hi, sa.grade,
			       trim_scale(SUM(sa.delta))::text,
			       trim_scale(ROUND(SUM(sa.delta) * COALESCE(rt.avg_rate, 0), 2))::text
			FROM stock_adjustments sa
			JOIN items i ON i.tenant_id = sa.tenant_id AND i.id = sa.item_id
			LEFT JOIN rates rt ON rt.item_id = sa.item_id
			WHERE sa.tenant_id = current_tenant() AND sa.source = 'count'
			  AND ($1 = '' OR sa.created_at >= $1::date) AND ($2 = '' OR sa.created_at < $2::date + interval '1 day')
			  AND ($3::uuid[] IS NULL OR sa.item_id = ANY($3))
			GROUP BY sa.created_at::date, sa.item_id, i.name_en, i.name_hi, sa.grade, rt.avg_rate
			ORDER BY sa.created_at::date DESC, i.name_en, sa.grade`, f.From, f.To, items)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "count-variance report failed")
			return
		}
		defer rows.Close()
		out := []row{}
		for rows.Next() {
			var v row
			if err := rows.Scan(&v.Day, &v.ItemID, &v.NameEn, &v.NameHi, &v.Grade, &v.Variance, &v.Value); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "count-variance report failed")
				return
			}
			out = append(out, v)
		}
		if wantsXLSX(r) {
			rows := make([][]string, len(out))
			for i, v := range out {
				rows[i] = []string{v.Day, v.NameEn, v.NameHi, v.Grade, v.Variance, v.Value}
			}
			writeXLSX(w, "count-variance", f.From+"_"+f.To,
				[]string{"Day", "Item", "Hindi", "Grade", "Variance", "Value"}, rows)
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"from": f.From, "to": f.To, "rows": out})
	}
}

// stockValuation values current on-hand stock at each item's weighted-average
// purchase rate (FR-STK-10, TC-STK-08). On-hand is the ledger sum of the loose
// grades (A + B + ungraded); packed stock (P) is already committed to a work
// order and excluded. The weighted average is Σ(qty·rate)/Σ(qty) over the
// item's confirmed stock-ins — the same basis the wastage report uses. This is
// a point-in-time snapshot, so it takes no date range.
func stockValuation(d modules.Deps) http.HandlerFunc {
	type row struct {
		ItemID   uuid.UUID `json:"itemId"`
		NameEn   string    `json:"nameEn"`
		NameHi   string    `json:"nameHi"`
		BaseUOM  string    `json:"baseUom"`
		OnHand   string    `json:"onHand"`
		AvgRate  string    `json:"avgRate"`
		Value    string    `json:"value"`
		AgeDays  *string   `json:"ageDaysSinceLastIn"`
		MovedIn  string    `json:"movedIn"`
		MovedOut string    `json:"movedOut"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		f := modules.ParseDateFilter(r)
		items := itemFilterIDs(r)
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "valuation report failed")
			return
		}
		defer tx.Rollback(r.Context())

		rows, err := tx.Query(r.Context(), `
			WITH rates AS (
				SELECT item_id, SUM(qty * rate) / NULLIF(SUM(qty), 0) AS avg_rate
				FROM stock_ins
				WHERE tenant_id = current_tenant() AND status = 'confirmed'
				GROUP BY item_id
			), onhand AS (
				SELECT split_part(key, '/', 1)::uuid AS item_id, SUM(cached_balance) AS qty
				FROM ledger_accounts
				WHERE tenant_id = current_tenant() AND kind = 'stock_item'
				  AND split_part(key, '/', 2) IN ('A', 'B', 'U')
				GROUP BY 1
			), age AS (
				SELECT item_id, MAX(fulfilment_date) AS last_in
				FROM stock_ins WHERE tenant_id = current_tenant() AND status = 'confirmed'
				GROUP BY item_id
			), moves AS (
				SELECT split_part(key, '/', 1)::uuid AS item_id,
				       SUM(delta) FILTER (WHERE delta > 0) AS in_qty,
				       SUM(-delta) FILTER (WHERE delta < 0) AS out_qty
				FROM ledger_entries
				WHERE tenant_id = current_tenant() AND kind = 'stock_item'
				  AND ($2 = '' OR ts::date >= $2::date) AND ($3 = '' OR ts::date <= $3::date)
				GROUP BY 1
			)
			SELECT o.item_id, i.name_en, i.name_hi, i.base_uom,
			       trim_scale(o.qty)::text,
			       trim_scale(ROUND(COALESCE(rt.avg_rate, 0), 2))::text,
			       trim_scale(ROUND(o.qty * COALESCE(rt.avg_rate, 0), 2))::text,
			       CASE WHEN ag.last_in IS NULL THEN NULL ELSE (CURRENT_DATE - ag.last_in)::text END,
			       trim_scale(COALESCE(mv.in_qty, 0))::text,
			       trim_scale(COALESCE(mv.out_qty, 0))::text
			FROM onhand o
			JOIN items i ON i.tenant_id = current_tenant() AND i.id = o.item_id
			LEFT JOIN rates rt ON rt.item_id = o.item_id
			LEFT JOIN age ag ON ag.item_id = o.item_id
			LEFT JOIN moves mv ON mv.item_id = o.item_id
			WHERE o.qty <> 0 AND ($1::uuid[] IS NULL OR o.item_id = ANY($1))
			ORDER BY i.name_en`, items, f.From, f.To)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "valuation report failed")
			return
		}
		defer rows.Close()
		out := []row{}
		for rows.Next() {
			var v row
			if err := rows.Scan(&v.ItemID, &v.NameEn, &v.NameHi, &v.BaseUOM, &v.OnHand, &v.AvgRate, &v.Value, &v.AgeDays, &v.MovedIn, &v.MovedOut); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "valuation report failed")
				return
			}
			out = append(out, v)
		}
		if wantsXLSX(r) {
			xlsx := make([][]string, len(out))
			for i, v := range out {
				xlsx[i] = []string{v.NameEn, v.NameHi, v.BaseUOM, v.OnHand, v.AvgRate, v.Value, derefOr(v.AgeDays), v.MovedIn, v.MovedOut}
			}
			writeXLSX(w, "stock-valuation", "snapshot",
				[]string{"Item", "Hindi", "UOM", "On hand", "Avg rate", "Value", "Age (days)", "Moved in", "Moved out"}, xlsx)
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"rows": out})
	}
}

// sales: accepted-delivered value per day, channel, and item — dispatched
// quantities minus typed returns, valued at the grade-adjusted PO rate (the
// same basis the invoice defaults use, FR-ANL-01 interim until settlement
// reconciliation lands in Phase 2).
func sales(d modules.Deps) http.HandlerFunc {
	type row struct {
		Day       string    `json:"day"`
		Channel   string    `json:"channel"`
		StoreCode string    `json:"storeCode"`
		Category  string    `json:"category"`
		ItemID    uuid.UUID `json:"itemId"`
		NameEn    string    `json:"nameEn"`
		Qty       string    `json:"qty"`
		Value     string    `json:"value"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		f := modules.ParseDateFilter(r)
		items := itemFilterIDs(r)
		store := r.URL.Query().Get("store")
		category := r.URL.Query().Get("category")
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "sales report failed")
			return
		}
		defer tx.Rollback(r.Context())

		rows, err := tx.Query(r.Context(), `
			WITH returns AS (
				SELECT rl.dispatch_line_id, SUM(rl.qty) AS qty
				FROM rtv_lines rl
				WHERE rl.tenant_id = current_tenant()
				GROUP BY rl.dispatch_line_id
			), po_rates AS (
				-- The order's own rate when the marketplace states one, else the
				-- agreed channel price for that item. Flipkart's file carries MRP
				-- (a consumer price) and no supply rate, so without the fallback
				-- every Flipkart sale valued at zero and the revenue column lied.
				SELECT p.store_id, pl.item_id, i.fulfilment_date,
				       COALESCE(MAX(pl.rate), MAX(icl.channel_price)) AS rate,
				       -- The rate is quoted per ORDER PACK; dispatch_lines.qty is in
				       -- BASE units. Carrying the pack size with the rate is what lets
				       -- the two be multiplied at all (same fix as inv/basis.go).
				       NULLIF(MAX(COALESCE(icl.pack_qty, 1)), 0) AS pack_qty
				FROM po_lines pl
				JOIN pos p ON p.tenant_id = pl.tenant_id AND p.id = pl.po_id AND p.status = 'active'
				JOIN indents i ON i.tenant_id = pl.tenant_id AND i.id = p.indent_id AND i.status = 'active'
				JOIN stores st ON st.tenant_id = p.tenant_id AND st.id = p.store_id
				LEFT JOIN item_channel_links icl
				       ON icl.tenant_id = pl.tenant_id AND icl.item_id = pl.item_id
				      AND icl.channel_id = st.channel_id AND icl.status = 'active'
				WHERE pl.tenant_id = current_tenant()
				GROUP BY p.store_id, pl.item_id, i.fulfilment_date
			)
			SELECT dsp.fulfilment_date::text, c.code, s.store_code, i.category, dl.item_id, i.name_en,
			       trim_scale(SUM(GREATEST(dl.qty - COALESCE(ret.qty, 0), 0)))::text,
			       trim_scale(ROUND(SUM(
			           GREATEST(dl.qty - COALESCE(ret.qty, 0), 0) *
			           COALESCE(pr.rate, 0) / COALESCE(pr.pack_qty, 1) * CASE WHEN dl.grade = 'B' THEN 0.5 ELSE 1 END
			       ), 2))::text
			FROM dispatch_lines dl
			JOIN dispatches dsp ON dsp.tenant_id = dl.tenant_id AND dsp.id = dl.dispatch_id AND dsp.status = 'confirmed'
			JOIN stores s ON s.tenant_id = dl.tenant_id AND s.id = dl.store_id
			JOIN channels c ON c.tenant_id = dl.tenant_id AND c.id = s.channel_id
			JOIN items i ON i.tenant_id = dl.tenant_id AND i.id = dl.item_id
			LEFT JOIN returns ret ON ret.dispatch_line_id = dl.id
			LEFT JOIN po_rates pr ON pr.store_id = dl.store_id AND pr.item_id = dl.item_id
			     AND pr.fulfilment_date = dsp.fulfilment_date
			WHERE dl.tenant_id = current_tenant()
			  AND ($1 = '' OR dsp.fulfilment_date >= $1::date) AND ($2 = '' OR dsp.fulfilment_date <= $2::date)
			  AND ($3::uuid[] IS NULL OR dl.item_id = ANY($3))
			  AND ($4 = '' OR s.store_code = $4)
			  AND ($5 = '' OR i.category = $5)
			GROUP BY dsp.fulfilment_date, c.code, s.store_code, i.category, dl.item_id, i.name_en
			ORDER BY dsp.fulfilment_date DESC, c.code, s.store_code, i.name_en`, f.From, f.To, items, store, category)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "sales report failed")
			return
		}
		defer rows.Close()
		out := []row{}
		for rows.Next() {
			var v row
			if err := rows.Scan(&v.Day, &v.Channel, &v.StoreCode, &v.Category, &v.ItemID, &v.NameEn, &v.Qty, &v.Value); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "sales report failed")
				return
			}
			out = append(out, v)
		}
		if wantsXLSX(r) {
			rows := make([][]string, len(out))
			for i, v := range out {
				rows[i] = []string{v.Day, v.Channel, v.StoreCode, v.Category, v.NameEn, v.Qty, v.Value}
			}
			writeXLSX(w, "sales", f.From+"_"+f.To,
				[]string{"Day", "Channel", "Store", "Category", "Item", "Qty", "Value"}, rows)
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"from": f.From, "to": f.To, "rows": out})
	}
}

// vendorWaste: the grading reject rate of each vendor's produce — the share of a
// vendor's inspected quantity that graded out as reject. This is the
// vendor-attributable waste a buyer should compensate for with extra buffer:
// grading reject traces to the stock-in's vendor, whereas packing waste is
// handling-driven and pooled (not vendor-traceable), so it is deliberately
// excluded. The window is optional — with no from/to it is all-time (the
// vendor's standing reputation, which is what the buying screen wants); a range
// narrows to graded_at within it. Superseded gradings (status 'corrected') are
// excluded so a correction is never double-counted. Returns a per-vendor
// summary and a per vendor×item drill in one call, so the buying screen can show
// both "this vendor's overall waste" and "…for this item".
func vendorWaste(d modules.Deps) http.HandlerFunc {
	type vrow struct {
		VendorID  uuid.UUID `json:"vendorId"`
		Vendor    string    `json:"vendor"`
		Inspected string    `json:"inspected"`
		Reject    string    `json:"reject"`
		WastePct  string    `json:"wastePct"`
	}
	type irow struct {
		VendorID  uuid.UUID `json:"vendorId"`
		ItemID    uuid.UUID `json:"itemId"`
		NameEn    string    `json:"nameEn"`
		Inspected string    `json:"inspected"`
		Reject    string    `json:"reject"`
		WastePct  string    `json:"wastePct"`
	}
	// Shared filter: exclude superseded gradings; optional graded_at window on
	// $1 (from) and $2 (to). Bounds are passed as text ('' when absent) so an
	// empty bound short-circuits before the ::date cast — avoids pgx having to
	// infer a type for an untyped nil parameter.
	const filt = ` AND g.status <> 'corrected'
		AND ($1 = '' OR g.graded_at >= $1::date)
		AND ($2 = '' OR g.graded_at < $2::date + interval '1 day')`
	// inspected = A + B + reject; waste% = reject / inspected.
	const inspected = `SUM(g.grade_a_qty + g.grade_b_qty + g.reject_qty)`
	const reject = `SUM(g.reject_qty)`
	return func(w http.ResponseWriter, r *http.Request) {
		fromArg, toArg := "", ""
		if from := r.URL.Query().Get("from"); from != "" {
			if _, err := time.Parse("2006-01-02", from); err != nil {
				httpapi.WriteError(w, http.StatusBadRequest, "from must be yyyy-mm-dd")
				return
			}
			fromArg = from
		}
		if to := r.URL.Query().Get("to"); to != "" {
			if _, err := time.Parse("2006-01-02", to); err != nil {
				httpapi.WriteError(w, http.StatusBadRequest, "to must be yyyy-mm-dd")
				return
			}
			toArg = to
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "vendor-waste report failed")
			return
		}
		defer tx.Rollback(r.Context())

		vrows, err := tx.Query(r.Context(), `
			SELECT v.id, v.name,
			       trim_scale(`+inspected+`)::text,
			       trim_scale(`+reject+`)::text,
			       trim_scale(ROUND(100.0 * `+reject+` / NULLIF(`+inspected+`, 0), 2))::text
			FROM grading_records g
			JOIN stock_ins si ON si.tenant_id = g.tenant_id AND si.id = g.stock_in_id
			JOIN vendors v ON v.tenant_id = g.tenant_id AND v.id = si.vendor_id
			WHERE g.tenant_id = current_tenant()`+filt+`
			GROUP BY v.id, v.name
			ORDER BY `+reject+` / NULLIF(`+inspected+`, 0) DESC NULLS LAST, v.name`, fromArg, toArg)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "vendor-waste report failed")
			return
		}
		vout := []vrow{}
		for vrows.Next() {
			var v vrow
			if err := vrows.Scan(&v.VendorID, &v.Vendor, &v.Inspected, &v.Reject, &v.WastePct); err != nil {
				vrows.Close()
				httpapi.WriteError(w, http.StatusInternalServerError, "vendor-waste report failed")
				return
			}
			vout = append(vout, v)
		}
		vrows.Close()

		irows, err := tx.Query(r.Context(), `
			SELECT v.id, g.item_id, i.name_en,
			       trim_scale(`+inspected+`)::text,
			       trim_scale(`+reject+`)::text,
			       trim_scale(ROUND(100.0 * `+reject+` / NULLIF(`+inspected+`, 0), 2))::text
			FROM grading_records g
			JOIN stock_ins si ON si.tenant_id = g.tenant_id AND si.id = g.stock_in_id
			JOIN vendors v ON v.tenant_id = g.tenant_id AND v.id = si.vendor_id
			JOIN items i ON i.tenant_id = g.tenant_id AND i.id = g.item_id
			WHERE g.tenant_id = current_tenant()`+filt+`
			GROUP BY v.id, v.name, g.item_id, i.name_en
			ORDER BY v.name, `+reject+` / NULLIF(`+inspected+`, 0) DESC NULLS LAST`, fromArg, toArg)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "vendor-waste report failed")
			return
		}
		defer irows.Close()
		iout := []irow{}
		for irows.Next() {
			var v irow
			if err := irows.Scan(&v.VendorID, &v.ItemID, &v.NameEn, &v.Inspected, &v.Reject, &v.WastePct); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "vendor-waste report failed")
				return
			}
			iout = append(iout, v)
		}

		if wantsXLSX(r) {
			xlsx := make([][]string, len(vout))
			for i, v := range vout {
				xlsx[i] = []string{v.Vendor, v.Inspected, v.Reject, v.WastePct}
			}
			writeXLSX(w, "vendor-waste", "all",
				[]string{"Vendor", "Inspected", "Reject", "Waste %"}, xlsx)
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"vendors": vout, "items": iout})
	}
}

func derefOr(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

// salesLines is the drill-through behind one sales cell. The sales report
// aggregates confirmed dispatch lines to a day×channel×store×category×item
// grain; a warehouse manager who queries a figure ("why is Tomato at this store
// ₹4,300 today?") needs the rows underneath it, not a re-export. Given the day,
// item, and store that identify a cell, this returns the individual dispatch
// lines that compose it and the invoice document(s) that bill that store-day.
//
// The per-line valuation reuses the aggregate's exact arithmetic — net of RTV
// returns, grade B at half rate, the PO rate with the channel-price fallback —
// so the drill reconciles to the cell to the paisa (FR-ANL-01 drill-through).
func salesLines(d modules.Deps) http.HandlerFunc {
	type line struct {
		DispatchID    uuid.UUID `json:"dispatchId"`
		VehicleNumber string    `json:"vehicleNumber"`
		Gate          string    `json:"gate"`
		StoreCode     string    `json:"storeCode"`
		Grade         string    `json:"grade"`
		Qty           string    `json:"qty"`
		ReturnedQty   string    `json:"returnedQty"`
		NetQty        string    `json:"netQty"`
		Rate          string    `json:"rate"`
		Value         string    `json:"value"`
		ConfirmedAt   *string   `json:"confirmedAt"`
	}
	type document struct {
		InvoiceID       uuid.UUID `json:"invoiceId"`
		FormattedNumber string    `json:"formattedNumber"`
		Status          string    `json:"status"`
		StoreCode       string    `json:"storeCode"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		date := r.URL.Query().Get("date")
		if _, err := time.Parse("2006-01-02", date); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "date must be yyyy-mm-dd")
			return
		}
		itemID, err := uuid.Parse(r.URL.Query().Get("itemId"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "itemId must be a uuid")
			return
		}
		store := r.URL.Query().Get("store")

		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "sales drill failed")
			return
		}
		defer tx.Rollback(r.Context())

		rows, err := tx.Query(r.Context(), `
			WITH returns AS (
				SELECT rl.dispatch_line_id, SUM(rl.qty) AS qty
				FROM rtv_lines rl
				WHERE rl.tenant_id = current_tenant()
				GROUP BY rl.dispatch_line_id
			), po_rates AS (
				SELECT p.store_id, pl.item_id, i.fulfilment_date,
				       COALESCE(MAX(pl.rate), MAX(icl.channel_price)) AS rate,
				       -- The rate is quoted per ORDER PACK; dispatch_lines.qty is in
				       -- BASE units. Carrying the pack size with the rate is what lets
				       -- the two be multiplied at all (same fix as inv/basis.go).
				       NULLIF(MAX(COALESCE(icl.pack_qty, 1)), 0) AS pack_qty
				FROM po_lines pl
				JOIN pos p ON p.tenant_id = pl.tenant_id AND p.id = pl.po_id AND p.status = 'active'
				JOIN indents i ON i.tenant_id = pl.tenant_id AND i.id = p.indent_id AND i.status = 'active'
				JOIN stores st ON st.tenant_id = p.tenant_id AND st.id = p.store_id
				LEFT JOIN item_channel_links icl
				       ON icl.tenant_id = pl.tenant_id AND icl.item_id = pl.item_id
				      AND icl.channel_id = st.channel_id AND icl.status = 'active'
				WHERE pl.tenant_id = current_tenant()
				GROUP BY p.store_id, pl.item_id, i.fulfilment_date
			)
			SELECT dl.dispatch_id, dsp.vehicle_number, dsp.gate, s.store_code, dl.grade,
			       trim_scale(dl.qty)::text,
			       trim_scale(COALESCE(ret.qty, 0))::text,
			       trim_scale(GREATEST(dl.qty - COALESCE(ret.qty, 0), 0))::text,
			       trim_scale(ROUND(COALESCE(pr.rate, 0) / COALESCE(pr.pack_qty, 1) * CASE WHEN dl.grade = 'B' THEN 0.5 ELSE 1 END, 2))::text,
			       trim_scale(ROUND(
			           GREATEST(dl.qty - COALESCE(ret.qty, 0), 0) *
			           COALESCE(pr.rate, 0) / COALESCE(pr.pack_qty, 1) * CASE WHEN dl.grade = 'B' THEN 0.5 ELSE 1 END, 2))::text,
			       dsp.confirmed_at
			FROM dispatch_lines dl
			JOIN dispatches dsp ON dsp.tenant_id = dl.tenant_id AND dsp.id = dl.dispatch_id AND dsp.status = 'confirmed'
			JOIN stores s ON s.tenant_id = dl.tenant_id AND s.id = dl.store_id
			LEFT JOIN returns ret ON ret.dispatch_line_id = dl.id
			LEFT JOIN po_rates pr ON pr.store_id = dl.store_id AND pr.item_id = dl.item_id
			     AND pr.fulfilment_date = dsp.fulfilment_date
			WHERE dl.tenant_id = current_tenant()
			  AND dsp.fulfilment_date = $1::date
			  AND dl.item_id = $2::uuid
			  AND ($3 = '' OR s.store_code = $3)
			ORDER BY dsp.confirmed_at NULLS LAST, dsp.vehicle_number, dl.grade`, date, itemID, store)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "sales drill failed")
			return
		}
		lines := []line{}
		for rows.Next() {
			var l line
			var confirmedAt sql.NullTime
			if err := rows.Scan(&l.DispatchID, &l.VehicleNumber, &l.Gate, &l.StoreCode, &l.Grade,
				&l.Qty, &l.ReturnedQty, &l.NetQty, &l.Rate, &l.Value, &confirmedAt); err != nil {
				rows.Close()
				httpapi.WriteError(w, http.StatusInternalServerError, "sales drill failed")
				return
			}
			if confirmedAt.Valid {
				s := confirmedAt.Time.Format(time.RFC3339)
				l.ConfirmedAt = &s
			}
			lines = append(lines, l)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "sales drill failed")
			return
		}

		// The document that bills the cell: one invoice covers a store's whole
		// PO for a day, so it is keyed by store-day, not item — the clicked
		// item appears as a line on it.
		drows, err := tx.Query(r.Context(), `
			SELECT inv.id, COALESCE(inv.formatted_number, ''), inv.status, s.store_code
			FROM invoices inv
			JOIN stores s ON s.tenant_id = inv.tenant_id AND s.id = inv.store_id
			WHERE inv.tenant_id = current_tenant()
			  AND inv.fulfilment_date = $1::date
			  AND ($2 = '' OR s.store_code = $2)
			ORDER BY inv.formatted_number NULLS LAST`, date, store)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "sales drill failed")
			return
		}
		docs := []document{}
		for drows.Next() {
			var doc document
			if err := drows.Scan(&doc.InvoiceID, &doc.FormattedNumber, &doc.Status, &doc.StoreCode); err != nil {
				drows.Close()
				httpapi.WriteError(w, http.StatusInternalServerError, "sales drill failed")
				return
			}
			docs = append(docs, doc)
		}
		drows.Close()
		if err := drows.Err(); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "sales drill failed")
			return
		}

		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"date":      date,
			"itemId":    itemID,
			"store":     store,
			"lines":     lines,
			"documents": docs,
		})
	}
}
