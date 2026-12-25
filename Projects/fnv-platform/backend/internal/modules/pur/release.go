package pur

// Releasing the day's buying list to the phones.
//
// The plan is built automatically when an indent is imported (FR-PUR-01), so
// buying never waits on somebody remembering to press "generate". What was
// missing is the other half: the moment a person looks at the list and says it
// is ready. Without it the buyers' phones showed every plan the instant it
// existed, including on days where half the codes were still in quarantine —
// a list that is real, plausible and short, with nothing on it to say so.
//
// So: still built automatically, still fully visible to the admin, and hidden
// from the phones until released. The admin is exactly who should be reading an
// incomplete list; the buyer at the mandi is exactly who should not.
//
// Releasing an incomplete day is allowed, but never by accident: the caller has
// to say so, because there are real mornings where the unmapped codes are for a
// channel that is not being bought today and waiting would be silly.

import (
	"encoding/json"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

func releasePlan(d modules.Deps, release bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		date := chi.URLParam(r, "date")
		if _, err := time.Parse("2006-01-02", date); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "date must be yyyy-mm-dd")
			return
		}
		var req struct {
			// Acknowledges that codes are still unmapped. Not a formality: it
			// is the difference between choosing to buy an incomplete list and
			// not knowing it was incomplete.
			EvenThoughIncomplete bool `json:"evenThoughIncomplete"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "release failed")
			return
		}
		defer tx.Rollback(ctx)

		if release {
			var lines int
			if err := tx.QueryRow(ctx, `
				SELECT COUNT(*) FROM purchase_plan_lines
				WHERE tenant_id = current_tenant() AND fulfilment_date = $1::date`,
				date).Scan(&lines); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "release failed")
				return
			}
			if lines == 0 {
				httpapi.WriteError(w, http.StatusConflict,
					"there is nothing to buy on "+date+" — releasing an empty list would send buyers out with no list at all")
				return
			}

			var unmappedCodes int
			if err := tx.QueryRow(ctx, `
				SELECT COUNT(DISTINCT q.channel_code)
				FROM quarantine_rows q
				JOIN indents i ON i.tenant_id = q.tenant_id AND i.id = q.indent_id
				WHERE q.tenant_id = current_tenant() AND q.status = 'open'
				  AND i.status = 'active' AND i.fulfilment_date = $1::date`,
				date).Scan(&unmappedCodes); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "release failed")
				return
			}
			if unmappedCodes > 0 && !req.EvenThoughIncomplete {
				httpapi.WriteError(w, http.StatusConflict,
					"this list is incomplete — orders under codes nobody has mapped yet are NOT on it. Map them first, or release anyway if today's buying does not need them.")
				return
			}

			if _, err := tx.Exec(ctx, `
				INSERT INTO purchase_plan_releases (tenant_id, fulfilment_date, released_by)
				VALUES (current_tenant(), $1::date, $2)
				ON CONFLICT (tenant_id, fulfilment_date)
				DO UPDATE SET released_at = now(), released_by = EXCLUDED.released_by`,
				date, caller.UserID); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "release failed")
				return
			}
			if err := audit.Record(ctx, tx, caller.UserID, "purchase_plan.released", "purchase_plan", date,
				nil, map[string]any{"lines": lines, "unmappedCodes": unmappedCodes}); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "release failed")
				return
			}
		} else {
			if _, err := tx.Exec(ctx, `
				DELETE FROM purchase_plan_releases
				WHERE tenant_id = current_tenant() AND fulfilment_date = $1::date`, date); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "withdraw failed")
				return
			}
			// Withdrawing does NOT undo any buying already recorded against the
			// list. It only stops the phones showing it, which is what somebody
			// wants when they spot a mapping mistake mid-morning.
			if err := audit.Record(ctx, tx, caller.UserID, "purchase_plan.withdrawn", "purchase_plan", date,
				nil, nil); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "withdraw failed")
				return
			}
		}

		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "release failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "released": release})
	}
}
