package rtv

// What is waiting at the gate to be looked at.
//
// The re-inspection endpoint has existed since B13 and nothing ever called it,
// so goods a store sent back were never actually re-checked: the quantity was
// recorded as returned and then simply believed. Whether those crates were
// still saleable or were compost was a question the system never asked.
//
// The reason it went unused is visible in the shape of the older list, which is
// per DISPATCH — fine for reviewing one trip afterwards, useless to somebody
// standing at a gate as two vans come back. They do not know the dispatch id;
// they know it is this evening and there are crates on the floor. So this
// answers the question they actually have: what has come back today, and what
// have I not looked at yet.

import (
	"net/http"
	"time"

	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

type awaitingLine struct {
	ID          uuid.UUID `json:"id"`
	DispatchID  uuid.UUID `json:"dispatchId"`
	NameEn      string    `json:"nameEn"`
	NameHi      string    `json:"nameHi"`
	Grade       string    `json:"grade"`
	StoreCode   string    `json:"storeCode"`
	Qty         string    `json:"qty"`
	UOM         string    `json:"uom"`
	Type        string    `json:"type"`
	ReasonCode  string    `json:"reasonCode"`
	DriverName  string    `json:"driverName"`
	Vehicle     string    `json:"vehicle"`
	Reinspected bool      `json:"reinspected"`
	// What the re-inspection found, once it has happened — so the screen can
	// show the finished ones rather than dropping them silently.
	GoodQty  *string `json:"goodQty"`
	WasteQty *string `json:"wasteQty"`
}

// listAwaitingReinspection reports the day's returned lines, unchecked first.
func listAwaitingReinspection(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		date := r.URL.Query().Get("date")
		if date == "" {
			date = time.Now().Format("2006-01-02")
		}
		if _, err := time.Parse("2006-01-02", date); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "date must be yyyy-mm-dd")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "returns list failed")
			return
		}
		defer tx.Rollback(r.Context())

		rows, err := tx.Query(r.Context(), `
			SELECT rl.id, dsp.id, i.name_en, i.name_hi, dl.grade, s.store_code,
			       trim_scale(rl.qty)::text, COALESCE(NULLIF(rl.uom, ''), i.base_uom),
			       rl.type, rl.reason_code,
			       COALESCE(u.name, ''), COALESCE(dsp.vehicle_number, ''),
			       rl.reinspect_good_qty IS NOT NULL,
			       trim_scale(rl.reinspect_good_qty)::text,
			       trim_scale(rl.reinspect_waste_qty)::text
			FROM rtv_lines rl
			JOIN rtv_notes n ON n.tenant_id = rl.tenant_id AND n.id = rl.rtv_note_id
			JOIN dispatch_lines dl ON dl.tenant_id = rl.tenant_id AND dl.id = rl.dispatch_line_id
			JOIN dispatches dsp ON dsp.tenant_id = dl.tenant_id AND dsp.id = dl.dispatch_id
			JOIN items i ON i.tenant_id = rl.tenant_id AND i.id = dl.item_id
			JOIN stores s ON s.tenant_id = rl.tenant_id AND s.id = n.store_id
			LEFT JOIN users u ON u.tenant_id = dsp.tenant_id AND u.id = dsp.driver_user_id
			WHERE rl.tenant_id = current_tenant() AND dsp.fulfilment_date = $1::date
			-- Unchecked first: that is the work. The finished ones stay visible
			-- underneath so somebody can see what has already been dealt with
			-- rather than wondering whether they imagined it.
			ORDER BY (rl.reinspect_good_qty IS NOT NULL), s.store_code, i.name_en`, date)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "returns list failed")
			return
		}
		defer rows.Close()

		out := []awaitingLine{}
		for rows.Next() {
			var l awaitingLine
			// 15 cols / 15 scans.
			if err := rows.Scan(&l.ID, &l.DispatchID, &l.NameEn, &l.NameHi, &l.Grade, &l.StoreCode,
				&l.Qty, &l.UOM, &l.Type, &l.ReasonCode, &l.DriverName, &l.Vehicle,
				&l.Reinspected, &l.GoodQty, &l.WasteQty); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "returns list failed")
				return
			}
			out = append(out, l)
		}
		if rows.Err() != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "returns list failed")
			return
		}

		pending := 0
		for _, l := range out {
			if !l.Reinspected {
				pending++
			}
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"date": date, "lines": out, "pending": pending,
		})
	}
}
