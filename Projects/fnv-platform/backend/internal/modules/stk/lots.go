package stk

// FR-STK-11 (TC-STK-10): the stock lot view. Each confirmed stock-in is a lot;
// the view lists, per lot, its received quantity, grade split, purchase rate,
// purchase (fulfilment) date, vendor, the indent(s) it serves, and whether it
// carried excess-to-stock. Filters by vendor and date narrow the list.
//
// "Remaining" is the lot's graded-good yield (grade A + B once graded, else the
// received quantity while still ungraded). Consumption (packing, dispatch)
// draws from the item+grade ledger POOL, not from a specific lot, so this is a
// received-based view; the item's current on-hand pool is returned alongside so
// the reconciliation is honest rather than implying per-lot depletion.

import (
	"net/http"
	"time"

	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

func stockLots(d modules.Deps) http.HandlerFunc {
	type indentRef struct {
		IndentID uuid.UUID `json:"indentId"`
		Channel  string    `json:"channel"`
	}
	type lot struct {
		LotID     uuid.UUID   `json:"lotId"`
		Date      string      `json:"date"`
		VendorID  uuid.UUID   `json:"vendorId"`
		Vendor    string      `json:"vendorName"`
		Received  string      `json:"received"`
		Rate      string      `json:"rate"`
		ExcessQty string      `json:"excessQty"`
		IsExcess  bool        `json:"isExcess"`
		GradeA    string      `json:"gradeA"`
		GradeB    string      `json:"gradeB"`
		Reject    string      `json:"reject"`
		Graded    bool        `json:"graded"`
		Remaining string      `json:"remaining"`
		Indents   []indentRef `json:"indents"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		itemID, err := uuid.Parse(r.URL.Query().Get("item"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "item is required")
			return
		}
		// Optional filters: absent → nil → the SQL predicate is a no-op.
		var vendorFilter *uuid.UUID
		if v := r.URL.Query().Get("vendor"); v != "" {
			vid, err := uuid.Parse(v)
			if err != nil {
				httpapi.WriteError(w, http.StatusBadRequest, "vendor must be a valid id")
				return
			}
			vendorFilter = &vid
		}
		var dateFilter *string
		if v := r.URL.Query().Get("date"); v != "" {
			if _, err := time.Parse("2006-01-02", v); err != nil {
				httpapi.WriteError(w, http.StatusBadRequest, "date must be yyyy-mm-dd")
				return
			}
			dateFilter = &v
		}

		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "lot view failed")
			return
		}
		defer tx.Rollback(r.Context())

		// Current on-hand pool for the item (loose grades), for reconciliation.
		onHand := map[string]string{}
		total := dec.Zero
		poolRows, err := tx.Query(r.Context(), `
			SELECT split_part(key, '/', 2), trim_scale(cached_balance)::text
			FROM ledger_accounts
			WHERE tenant_id = current_tenant() AND kind = 'stock_item'
			  AND split_part(key, '/', 1)::uuid = $1
			  AND split_part(key, '/', 2) IN ('A', 'B', 'U') AND cached_balance <> 0`, itemID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "lot view failed")
			return
		}
		for poolRows.Next() {
			var grade, qty string
			if err := poolRows.Scan(&grade, &qty); err != nil {
				poolRows.Close()
				httpapi.WriteError(w, http.StatusInternalServerError, "lot view failed")
				return
			}
			onHand[grade] = qty
			total = total.Add(dec.MustNew(qty))
		}
		poolRows.Close()

		// Linked indents for the item, mapped by fulfilment date. A stock-in for
		// an item on a date serves that date's indent(s) for the item, reached
		// po_lines → pos → indents (the same path the requirement uses).
		indentsByDate := map[string][]indentRef{}
		indRows, err := tx.Query(r.Context(), `
			SELECT DISTINCT ind.fulfilment_date::text, ind.id, c.code
			FROM po_lines pl
			JOIN pos p ON p.tenant_id = pl.tenant_id AND p.id = pl.po_id AND p.status = 'active'
			JOIN indents ind ON ind.tenant_id = pl.tenant_id AND ind.id = p.indent_id AND ind.status = 'active'
			JOIN channels c ON c.tenant_id = ind.tenant_id AND c.id = ind.channel_id
			WHERE pl.tenant_id = current_tenant() AND pl.item_id = $1`, itemID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "lot view failed")
			return
		}
		for indRows.Next() {
			var date string
			var ref indentRef
			if err := indRows.Scan(&date, &ref.IndentID, &ref.Channel); err != nil {
				indRows.Close()
				httpapi.WriteError(w, http.StatusInternalServerError, "lot view failed")
				return
			}
			indentsByDate[date] = append(indentsByDate[date], ref)
		}
		indRows.Close()

		rows, err := tx.Query(r.Context(), `
			SELECT s.id, s.fulfilment_date::text, v.id, v.name,
			       trim_scale(s.qty)::text, trim_scale(s.rate)::text, trim_scale(s.excess_qty)::text,
			       trim_scale(COALESCE(g.a, 0))::text, trim_scale(COALESCE(g.b, 0))::text,
			       trim_scale(COALESCE(g.reject, 0))::text,
			       (g.stock_in_id IS NOT NULL)
			FROM stock_ins s
			JOIN vendors v ON v.tenant_id = s.tenant_id AND v.id = s.vendor_id
			LEFT JOIN (
				SELECT stock_in_id, SUM(grade_a_qty) AS a, SUM(grade_b_qty) AS b, SUM(reject_qty) AS reject
				FROM grading_records
				WHERE tenant_id = current_tenant() AND status = 'active'
				GROUP BY stock_in_id
			) g ON g.stock_in_id = s.id
			WHERE s.tenant_id = current_tenant() AND s.item_id = $1 AND s.status = 'confirmed'
			  AND ($2::uuid IS NULL OR s.vendor_id = $2)
			  AND ($3::date IS NULL OR s.fulfilment_date = $3::date)
			ORDER BY s.fulfilment_date DESC, s.created_at DESC`, itemID, vendorFilter, dateFilter)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "lot view failed")
			return
		}
		defer rows.Close()
		lots := []lot{}
		for rows.Next() {
			var l lot
			if err := rows.Scan(&l.LotID, &l.Date, &l.VendorID, &l.Vendor,
				&l.Received, &l.Rate, &l.ExcessQty, &l.GradeA, &l.GradeB, &l.Reject, &l.Graded); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "lot view failed")
				return
			}
			l.IsExcess = dec.MustNew(l.ExcessQty).IsPositive()
			// Remaining: graded-good yield (A + B) once graded, else the full
			// received quantity while the lot is still ungraded.
			if l.Graded {
				l.Remaining = dec.Qty(dec.MustNew(l.GradeA).Add(dec.MustNew(l.GradeB))).String()
			} else {
				l.Remaining = l.Received
			}
			l.Indents = indentsByDate[l.Date]
			if l.Indents == nil {
				l.Indents = []indentRef{}
			}
			lots = append(lots, l)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"itemId": itemID,
			"onHand": map[string]any{
				"A": onHand["A"], "B": onHand["B"], "U": onHand["U"], "total": total.String(),
			},
			"lots": lots,
		})
	}
}
