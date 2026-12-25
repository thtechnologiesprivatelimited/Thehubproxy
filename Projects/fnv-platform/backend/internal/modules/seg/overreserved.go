package seg

// ADR 0005 migration aid: the over-reserved report.
//
// The confirm guard binds every confirmation made after it ships, but the day
// it landed there were already confirmed lines whose sum exceeds packed stock
// (that is exactly what produced dispatch 241). Silently un-confirming a
// supervisor's work would be worse than the gap — and send-off ship-and-short
// already drains it safely — so instead this makes the overage visible: for a
// date, every item where reserved-and-undispatched confirmed quantity exceeds
// the packed balance, with the offending lines. An operator corrects those by
// hand (adjust a line down, or dispatch and short it). Retire once history is
// clean.

import (
	"net/http"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

func overReserved(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		date := r.URL.Query().Get("date")
		if date == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "date query param is required (yyyy-mm-dd)")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "report failed")
			return
		}
		defer tx.Rollback(r.Context())

		// Per item on the date: packed balance vs the sum of confirmed,
		// undispatched segregation. Only rows where reserved > packed are
		// returned — the items that cannot all ship.
		rows, err := tx.Query(r.Context(), `
			WITH reserved AS (
				SELECT sl.item_id,
				       SUM(sl.confirmed_qty) AS reserved_qty,
				       array_agg(s.store_code ORDER BY s.store_code) AS stores
				FROM segregation_lines sl
				JOIN stores s ON s.tenant_id = sl.tenant_id AND s.id = sl.store_id
				WHERE sl.tenant_id = current_tenant()
				  AND sl.fulfilment_date = $1::date
				  AND sl.status = 'confirmed'
				  AND NOT EXISTS (SELECT 1 FROM dispatch_lines dl
				                  JOIN dispatches d2 ON d2.tenant_id = dl.tenant_id AND d2.id = dl.dispatch_id
				                  WHERE dl.tenant_id = sl.tenant_id AND dl.segregation_line_id = sl.id
				                    AND d2.status <> 'corrected')
				GROUP BY sl.item_id
			)
			SELECT i.name_en,
			       trim_scale(r.reserved_qty)::text,
			       trim_scale(COALESCE(la.cached_balance, 0))::text,
			       trim_scale(r.reserved_qty - COALESCE(la.cached_balance, 0))::text,
			       r.stores
			FROM reserved r
			JOIN items i ON i.tenant_id = current_tenant() AND i.id = r.item_id
			LEFT JOIN ledger_accounts la ON la.tenant_id = current_tenant()
			       AND la.kind = 'stock_item' AND la.key = r.item_id::text || '/P'
			WHERE r.reserved_qty > COALESCE(la.cached_balance, 0)
			ORDER BY (r.reserved_qty - COALESCE(la.cached_balance, 0)) DESC`,
			date)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "report failed")
			return
		}
		defer rows.Close()

		type row struct {
			NameEn   string   `json:"nameEn"`
			Reserved string   `json:"reserved"`
			Packed   string   `json:"packed"`
			Over     string   `json:"over"`
			Stores   []string `json:"stores"`
		}
		out := []row{}
		for rows.Next() {
			var rr row
			if err := rows.Scan(&rr.NameEn, &rr.Reserved, &rr.Packed, &rr.Over, &rr.Stores); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "report failed")
				return
			}
			out = append(out, rr)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"items": out})
	}
}
