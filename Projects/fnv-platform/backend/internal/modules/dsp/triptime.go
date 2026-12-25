package dsp

// Trip departure and return times (developer request #10).
//
// The dispatch already carried confirmed_at, but that is the moment a supervisor
// signed the trip off, not the moment the vehicle left — a trip confirmed at
// 05:00 and actually driven at 06:30 was indistinguishable from one that left
// straight away. Two explicit stamps make trip duration a fact instead of an
// inference from an unrelated event.
//
// The driver stamps their own trip: the route carries an ownership check so a
// driver may mark only theirs, while a supervisor with DSP:Write may mark any.

import (
	"context"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

// DispatchOwner reports whether the caller is the driver of this dispatch.
func DispatchOwner(d modules.Deps, param string) rbac.OwnershipFn {
	return func(ctx context.Context) (bool, error) {
		id, ok := httpapi.IdentityFromContext(ctx)
		if !ok {
			return false, nil
		}
		dispatchID, err := uuid.Parse(chi.URLParamFromCtx(ctx, param))
		if err != nil {
			return false, nil
		}
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			return false, err
		}
		defer tx.Rollback(ctx)
		var owns bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (SELECT 1 FROM dispatches
			WHERE tenant_id = current_tenant() AND id = $1 AND driver_user_id = $2)`,
			dispatchID, id.UserID).Scan(&owns); err != nil {
			return false, err
		}
		return owns, nil
	}
}

// markTripTime stamps departed_at or returned_at, once.
//
// column is a compile-time constant from the two call sites, never user input.
func markTripTime(d modules.Deps, column string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		dispatchID, err := uuid.Parse(chi.URLParam(r, "dispatchID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid dispatch id")
			return
		}
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "trip time failed")
			return
		}
		defer tx.Rollback(ctx)

		var status string
		var departed, returned *string
		if err := tx.QueryRow(ctx, `
			SELECT status, departed_at::text, returned_at::text FROM dispatches
			WHERE tenant_id = current_tenant() AND id = $1`,
			dispatchID).Scan(&status, &departed, &returned); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "trip not found")
			return
		}

		// A trip cannot leave before it has been sent off, and cannot come back
		// before it left. Both are refusals rather than silent no-ops, because a
		// missing stamp read as "not yet" is indistinguishable from a bug.
		if column == "departed_at" {
			if status != "confirmed" {
				httpapi.WriteError(w, http.StatusConflict,
					"this trip has not been sent off yet — confirm it before recording departure")
				return
			}
			if departed != nil {
				httpapi.WriteError(w, http.StatusConflict, "departure was already recorded at "+*departed)
				return
			}
		} else {
			if departed == nil {
				httpapi.WriteError(w, http.StatusConflict, "record the departure before the return")
				return
			}
			if returned != nil {
				httpapi.WriteError(w, http.StatusConflict, "return was already recorded at "+*returned)
				return
			}
		}

		if _, err := tx.Exec(ctx, `
			UPDATE dispatches SET `+column+` = now()
			WHERE tenant_id = current_tenant() AND id = $1`, dispatchID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "trip time failed")
			return
		}
		// RFC3339 via time.Time, NOT ::text — see the note in dsp.go's trip view.
		// A Postgres timestamp literal reaches the phone unparseable and gets
		// printed raw where a time of day belongs.
		var at time.Time
		if err := tx.QueryRow(ctx, `SELECT `+column+` FROM dispatches
			WHERE tenant_id = current_tenant() AND id = $1`, dispatchID).Scan(&at); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "trip time failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "trip time failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, column: at})
	}
}
