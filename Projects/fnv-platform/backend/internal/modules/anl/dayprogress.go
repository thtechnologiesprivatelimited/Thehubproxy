package anl

// Today's progress: when the day's work actually happened.
//
// The existing day-pipeline answers HOW MUCH — ordered, bought, graded, packed,
// dispatched, as five quantities. It contains no timestamp at all, so it cannot
// answer the question the client is really asking, which is whether the morning
// is running late.
//
// This is the same day, told in times. Deliberately a separate endpoint rather
// than more fields on the pipeline: the dashboard depends on that shape, and a
// screen answering "are we behind?" wants a different thing from one answering
// "did we buy enough?".
//
// Everything here is measured, never estimated. A stage that has not started
// reports null, and null renders as a blank — a dash on a screen is honest
// about not knowing, and a fabricated time is not.

import (
	"net/http"
	"time"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

type stageTiming struct {
	Key   string `json:"key"`
	Label string `json:"label"`
	// First and last activity in this stage, or null where nothing has happened.
	StartedAt *string `json:"startedAt"`
	EndedAt   *string `json:"endedAt"`
	// Minutes between them, null unless both are known.
	Minutes *int `json:"minutes"`
	// How many things are in flight versus finished, so "3 of 8 packers done"
	// reads without arithmetic.
	Done  int `json:"done"`
	Total int `json:"total"`
}

type tripTiming struct {
	DispatchID string  `json:"dispatchId"`
	DriverName string  `json:"driverName"`
	Vehicle    string  `json:"vehicle"`
	DepartedAt *string `json:"departedAt"`
	ReturnedAt *string `json:"returnedAt"`
	Minutes    *int    `json:"minutes"`
	Stores     int     `json:"stores"`
	StillOut   bool    `json:"stillOut"`
}

// dayProgress reports when each stage of the day began and ended.
func dayProgress(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		date := r.URL.Query().Get("date")
		if _, err := time.Parse("2006-01-02", date); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "date must be yyyy-mm-dd")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "day progress failed")
			return
		}
		defer tx.Rollback(r.Context())

		stages := []stageTiming{}

		// Buying: from the first purchase recorded to the last.
		var buyFrom, buyTo *string
		var buyDone, buyTotal int
		if err := tx.QueryRow(r.Context(), `
			SELECT MIN(purchase_datetime)::text, MAX(purchase_datetime)::text, COUNT(*), COUNT(*)
			FROM purchases
			WHERE tenant_id = current_tenant() AND fulfilment_date = $1::date AND status = 'active'`,
			date).Scan(&buyFrom, &buyTo, &buyDone, &buyTotal); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "day progress failed")
			return
		}
		stages = append(stages, stageTiming{Key: "buying", Label: "Buying",
			StartedAt: buyFrom, EndedAt: buyTo, Minutes: minutesBetween(buyFrom, buyTo),
			Done: buyDone, Total: buyTotal})

		// Goods-in: the gate. done vs total is receipts against purchase lines,
		// so "14 of 20" means six deliveries have not turned up yet.
		var gateFrom, gateTo *string
		var gated, expected int
		if err := tx.QueryRow(r.Context(), `
			SELECT MIN(s.gate_at)::text, MAX(s.gate_at)::text,
			       COUNT(s.id),
			       (SELECT COUNT(*) FROM purchase_lines pl
			         JOIN purchases p ON p.tenant_id = pl.tenant_id AND p.id = pl.purchase_id
			        WHERE pl.tenant_id = current_tenant() AND p.fulfilment_date = $1::date
			          AND p.status = 'active')
			FROM stock_ins s
			WHERE s.tenant_id = current_tenant() AND s.fulfilment_date = $1::date
			  AND s.gate_at IS NOT NULL`, date).Scan(&gateFrom, &gateTo, &gated, &expected); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "day progress failed")
			return
		}
		stages = append(stages, stageTiming{Key: "goodsIn", Label: "Goods in",
			StartedAt: gateFrom, EndedAt: gateTo, Minutes: minutesBetween(gateFrom, gateTo),
			Done: gated, Total: expected})

		// Grading.
		var gradeFrom, gradeTo *string
		var graded int
		if err := tx.QueryRow(r.Context(), `
			SELECT MIN(g.graded_at)::text, MAX(g.graded_at)::text, COUNT(*)
			FROM grading_records g
			JOIN stock_ins s ON s.tenant_id = g.tenant_id AND s.id = g.stock_in_id
			WHERE g.tenant_id = current_tenant() AND s.fulfilment_date = $1::date
			  AND g.status = 'active'`, date).Scan(&gradeFrom, &gradeTo, &graded); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "day progress failed")
			return
		}
		stages = append(stages, stageTiming{Key: "grading", Label: "Grading",
			StartedAt: gradeFrom, EndedAt: gradeTo, Minutes: minutesBetween(gradeFrom, gradeTo),
			Done: graded, Total: gated})

		// Packing. started_at/completed_at are stamped on the transition
		// (migration 0040); the day ENDS when the last work order finishes, so
		// completed_at is only reported once every one of them has.
		var packFrom, packTo *string
		var packDone, packTotal int
		if err := tx.QueryRow(r.Context(), `
			SELECT MIN(started_at)::text,
			       -- NULL while anything is still open: a day is not finished
			       -- because the fastest packer went home.
			       CASE WHEN COUNT(*) FILTER (WHERE completed_at IS NULL AND status <> 'cancelled') = 0
			            THEN MAX(completed_at)::text END,
			       COUNT(*) FILTER (WHERE status = 'done'),
			       COUNT(*) FILTER (WHERE status <> 'cancelled')
			FROM work_orders
			WHERE tenant_id = current_tenant() AND fulfilment_date = $1::date`,
			date).Scan(&packFrom, &packTo, &packDone, &packTotal); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "day progress failed")
			return
		}
		stages = append(stages, stageTiming{Key: "packing", Label: "Packing",
			StartedAt: packFrom, EndedAt: packTo, Minutes: minutesBetween(packFrom, packTo),
			Done: packDone, Total: packTotal})

		// Dispatch, across every trip.
		var dispFrom, dispTo *string
		var back, trips int
		if err := tx.QueryRow(r.Context(), `
			SELECT MIN(departed_at)::text,
			       CASE WHEN COUNT(*) FILTER (WHERE departed_at IS NOT NULL AND returned_at IS NULL) = 0
			            THEN MAX(returned_at)::text END,
			       COUNT(*) FILTER (WHERE returned_at IS NOT NULL),
			       COUNT(*)
			FROM dispatches
			WHERE tenant_id = current_tenant() AND fulfilment_date = $1::date
			  AND status IN ('confirmed', 'corrected')`, date).Scan(&dispFrom, &dispTo, &back, &trips); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "day progress failed")
			return
		}
		stages = append(stages, stageTiming{Key: "dispatch", Label: "Dispatch",
			StartedAt: dispFrom, EndedAt: dispTo, Minutes: minutesBetween(dispFrom, dispTo),
			Done: back, Total: trips})

		// Per-trip detail: the durations that were computed nowhere.
		rows, err := tx.Query(r.Context(), `
			SELECT d.id::text, COALESCE(u.name, ''), COALESCE(d.vehicle_number, ''),
			       d.departed_at::text, d.returned_at::text,
			       (SELECT COUNT(DISTINCT dl.store_id) FROM dispatch_lines dl
			         WHERE dl.tenant_id = d.tenant_id AND dl.dispatch_id = d.id)
			FROM dispatches d
			LEFT JOIN users u ON u.tenant_id = d.tenant_id AND u.id = d.driver_user_id
			WHERE d.tenant_id = current_tenant() AND d.fulfilment_date = $1::date
			  AND d.status IN ('confirmed', 'corrected')
			ORDER BY d.departed_at NULLS LAST`, date)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "day progress failed")
			return
		}
		defer rows.Close()
		out := []tripTiming{}
		for rows.Next() {
			var t tripTiming
			// 6 cols / 6 scans.
			if err := rows.Scan(&t.DispatchID, &t.DriverName, &t.Vehicle,
				&t.DepartedAt, &t.ReturnedAt, &t.Stores); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "day progress failed")
				return
			}
			t.Minutes = minutesBetween(t.DepartedAt, t.ReturnedAt)
			t.StillOut = t.DepartedAt != nil && t.ReturnedAt == nil
			out = append(out, t)
		}
		if rows.Err() != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "day progress failed")
			return
		}

		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"date": date, "stages": stages, "trips": out,
		})
	}
}

// minutesBetween is null unless both ends are known. A duration measured from a
// missing start is a guess, and this screen exists to replace guessing.
func minutesBetween(from, to *string) *int {
	if from == nil || to == nil {
		return nil
	}
	start, err1 := time.Parse(time.RFC3339, normaliseTS(*from))
	end, err2 := time.Parse(time.RFC3339, normaliseTS(*to))
	if err1 != nil || err2 != nil || end.Before(start) {
		return nil
	}
	m := int(end.Sub(start).Minutes())
	return &m
}

// Postgres renders timestamptz as "2026-08-05 06:12:33.123456+00"; Go wants a
// T and no space before the zone.
func normaliseTS(s string) string {
	if len(s) < 19 {
		return s
	}
	out := []rune(s)
	if out[10] == ' ' {
		out[10] = 'T'
	}
	str := string(out)
	if len(str) > 3 && (str[len(str)-3] == '+' || str[len(str)-3] == '-') {
		str += ":00"
	}
	return str
}
