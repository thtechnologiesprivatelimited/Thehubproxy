package rtv

// The day's fulfilment report (developer request #12).
//
// At day-close the Admin needs one answer: was every order served? The pieces
// already existed — fill rate computes ordered-vs-delivered per item, store and
// channel — but they were spread across a report nobody opens at close time and
// there was no verdict, so "is the day complete?" was a question you answered by
// reading a table and doing the subtraction yourself.
//
// So this reuses that arithmetic and adds the two things it lacked: a per-row
// shortfall, and a Complete/Incomplete verdict for the day as a whole. Delivered
// is dispatched minus what came back not-sent or rejected at the gate, because
// stock that left the warehouse and returned was never fulfilment.
//
// It reads live rather than being snapshotted at close. A report frozen at close
// would disagree with the ledger the moment a late return landed or an Admin
// corrected a dispatch, and a fulfilment figure that no longer reconciles is
// worse than one that moves.

import (
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

func fulfilmentReport(d modules.Deps) http.HandlerFunc {
	type row struct {
		Channel   string    `json:"channel"`
		StoreCode string    `json:"storeCode"`
		ItemID    uuid.UUID `json:"itemId"`
		NameEn    string    `json:"nameEn"`
		UOM       string    `json:"uom"`
		Ordered   string    `json:"ordered"`
		Delivered string    `json:"delivered"`
		Shortfall string    `json:"shortfall"`
		FillPct   string    `json:"fillPct"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		date := chi.URLParam(r, "date")
		if _, err := time.Parse("2006-01-02", date); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "date must be yyyy-mm-dd")
			return
		}
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "fulfilment report failed")
			return
		}
		defer tx.Rollback(ctx)

		rows, err := tx.Query(ctx, `
			WITH ordered AS (
				SELECT p.store_id, pl.item_id, SUM(to_item_unit(pl.base_qty, pl.purchase_uom, itu.base_uom, itu.uom_conversions)) AS qty
				FROM po_lines pl
				JOIN pos p ON p.tenant_id = pl.tenant_id AND p.id = pl.po_id AND p.status = 'active'
				JOIN indents i ON i.tenant_id = pl.tenant_id AND i.id = p.indent_id AND i.status = 'active'
				JOIN items itu ON itu.tenant_id = pl.tenant_id AND itu.id = pl.item_id
				WHERE pl.tenant_id = current_tenant() AND i.fulfilment_date = $1::date
				GROUP BY p.store_id, pl.item_id
			), dispatched AS (
				SELECT dl.store_id, dl.item_id, SUM(dl.qty) AS qty
				FROM dispatch_lines dl
				JOIN dispatches dsp ON dsp.tenant_id = dl.tenant_id AND dsp.id = dl.dispatch_id
				WHERE dl.tenant_id = current_tenant() AND dsp.fulfilment_date = $1::date
				  AND dsp.status = 'confirmed'
				GROUP BY dl.store_id, dl.item_id
			), returned AS (
				-- Not-sent and gate-rejected never reached the shelf, so they
				-- are not fulfilment. Damage found later is a separate loss and
				-- deliberately excluded: the store did receive that stock.
				SELECT n.store_id, dl.item_id, SUM(rl.qty) AS qty
				FROM rtv_lines rl
				JOIN rtv_notes n ON n.tenant_id = rl.tenant_id AND n.id = rl.rtv_note_id
				JOIN dispatch_lines dl ON dl.tenant_id = rl.tenant_id AND dl.id = rl.dispatch_line_id
				JOIN dispatches dsp ON dsp.tenant_id = rl.tenant_id AND dsp.id = n.dispatch_id
				WHERE rl.tenant_id = current_tenant() AND dsp.fulfilment_date = $1::date
				  AND rl.type IN ('not_sent', 'gate_rejected')
				GROUP BY n.store_id, dl.item_id
			)
			SELECT c.code, s.store_code, o.item_id, it.name_en, it.base_uom,
			       trim_scale(o.qty)::text,
			       trim_scale(GREATEST(COALESCE(d.qty, 0) - COALESCE(u.qty, 0), 0))::text,
			       trim_scale(GREATEST(o.qty - GREATEST(COALESCE(d.qty, 0) - COALESCE(u.qty, 0), 0), 0))::text,
			       trim_scale(ROUND(100 * GREATEST(COALESCE(d.qty, 0) - COALESCE(u.qty, 0), 0)
			                        / NULLIF(o.qty, 0), 2))::text
			FROM ordered o
			JOIN stores s ON s.tenant_id = current_tenant() AND s.id = o.store_id
			JOIN channels c ON c.tenant_id = current_tenant() AND c.id = s.channel_id
			JOIN items it ON it.tenant_id = current_tenant() AND it.id = o.item_id
			LEFT JOIN dispatched d ON d.store_id = o.store_id AND d.item_id = o.item_id
			LEFT JOIN returned u ON u.store_id = o.store_id AND u.item_id = o.item_id
			-- Worst first: the point of the report is what went wrong.
			ORDER BY (o.qty - GREATEST(COALESCE(d.qty, 0) - COALESCE(u.qty, 0), 0)) DESC,
			         c.code, s.store_code, it.name_en`, date)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "fulfilment report failed")
			return
		}
		defer rows.Close()

		out := []row{}
		shortRows := 0
		byChannel := map[string]int{}
		for rows.Next() {
			var x row
			// 9 cols / 9 scans.
			if err := rows.Scan(&x.Channel, &x.StoreCode, &x.ItemID, &x.NameEn, &x.UOM,
				&x.Ordered, &x.Delivered, &x.Shortfall, &x.FillPct); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "fulfilment report failed")
				return
			}
			if s, err := dec.New(x.Shortfall); err == nil && s.IsPositive() {
				shortRows++
				byChannel[x.Channel]++
			}
			out = append(out, x)
		}

		// The day is only complete when nothing is short AND nothing is still
		// unmapped — demand sitting in quarantine was never ordered as far as
		// the rest of this report is concerned, so without this check a day
		// could read Complete while an entire channel code went unserved.
		var openQuarantine int
		if err := tx.QueryRow(ctx, `
			SELECT COUNT(*) FROM quarantine_rows q
			JOIN indents i ON i.tenant_id = q.tenant_id AND i.id = q.indent_id
			WHERE q.tenant_id = current_tenant() AND q.status = 'open'
			  AND i.status = 'active' AND i.fulfilment_date = $1::date`, date).Scan(&openQuarantine); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "fulfilment report failed")
			return
		}

		closed, err := modules.DayClosed(ctx, tx, date)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "fulfilment report failed")
			return
		}

		// Three states, not two. A day nobody ordered on has nothing short and
		// nothing unmapped, so a two-state verdict calls it "complete" — a green
		// badge on a day where no work happened, which is exactly what an Admin
		// who lands on the wrong date sees. "Nothing ordered" is the honest
		// answer and cannot be mistaken for a day that went well.
		status := "complete"
		switch {
		case len(out) == 0 && openQuarantine == 0:
			status = "nothing_ordered"
		case shortRows > 0 || openQuarantine > 0:
			status = "incomplete"
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"date": date, "rows": out, "status": status,
			"shortRows": shortRows, "totalRows": len(out),
			"shortByChannel": byChannel,
			"openQuarantine": openQuarantine,
			"dayClosed":      closed,
		})
	}
}
