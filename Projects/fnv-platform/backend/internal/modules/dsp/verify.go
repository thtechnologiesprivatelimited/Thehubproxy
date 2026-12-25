package dsp

// Sending a line that was never scanned, and saying why.
//
// This began as a supervisor's line-by-line tick in the office, and for a while
// it was what confirmation waited on. The trouble was that the driver was
// ALREADY checking the same crate at the gate with a barcode — and that scan
// gated nothing. Two people checked every line, only one of them was holding the
// goods, and it was the other one who counted. The office tick is what people
// meant when they called dispatch complicated, and they were right.
//
// The gate scan is now the check (see confirmDispatch). What survives here is
// the exception: a barcode can be torn, soaked or missing, and refusing to move
// the van teaches people to stop scanning rather than to scan. So a line may go
// unscanned when somebody states a reason — recorded against their name, which
// is what makes it an exception rather than a habit.

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

func itoa(n int) string { return strconv.Itoa(n) }

func verifyDispatchLine(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		lineID, err := uuid.Parse(chi.URLParam(r, "lineID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid line id")
			return
		}
		var req struct {
			// Withdrawing the override, for somebody who then finds the barcode.
			// Only possible while the trip is still a draft.
			Unverify bool `json:"unverify"`
			// Why this line is going without a scan. Required, because an
			// exception nobody has to explain becomes the way the job is done.
			Reason string `json:"reason"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "verification failed")
			return
		}
		defer tx.Rollback(ctx)

		var status string
		if err := tx.QueryRow(ctx, `
			SELECT dsp.status FROM dispatch_lines dl
			JOIN dispatches dsp ON dsp.tenant_id = dl.tenant_id AND dsp.id = dl.dispatch_id
			WHERE dl.tenant_id = current_tenant() AND dl.id = $1`, lineID).Scan(&status); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "dispatch line not found")
			return
		}
		// Once the van has gone, the check is a record of what was done at
		// loading. Editing it afterwards would make the trail describe a
		// verification that never happened.
		if status != "draft" {
			httpapi.WriteError(w, http.StatusConflict,
				"this trip has already been sent off; its verification is a record of what happened at loading")
			return
		}

		if req.Unverify {
			if _, err := tx.Exec(ctx, `
				UPDATE dispatch_lines SET verified_at = NULL, verified_by = NULL, verify_reason = NULL
				WHERE tenant_id = current_tenant() AND id = $1`, lineID); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "verification failed")
				return
			}
		} else {
			// An override on a line that WAS scanned is somebody clicking the
			// wrong thing: there is nothing to excuse. Saying so is friendlier
			// than silently recording a reason against a normal line.
			var scanCount int
			if err := tx.QueryRow(ctx, `
				SELECT jsonb_array_length(scans) FROM dispatch_lines
				WHERE tenant_id = current_tenant() AND id = $1`, lineID).Scan(&scanCount); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "verification failed")
				return
			}
			if scanCount > 0 {
				httpapi.WriteError(w, http.StatusConflict,
					"this line was already scanned at the gate — it needs no reason to travel")
				return
			}
			// A reason nobody has to give is a reason nobody gives, and the
			// exception quietly becomes the process.
			reason := strings.TrimSpace(req.Reason)
			if reason == "" {
				httpapi.WriteError(w, http.StatusBadRequest,
					"say why this item is going without a gate scan — a torn label and a missing crate look identical without it")
				return
			}
			if _, err := tx.Exec(ctx, `
				UPDATE dispatch_lines SET verified_at = now(), verified_by = $2, verify_reason = $3
				WHERE tenant_id = current_tenant() AND id = $1`, lineID, caller.UserID, reason); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "verification failed")
				return
			}
		}

		// What is still standing between this trip and the road: lines with
		// neither a scan nor a stated reason.
		var remaining int
		if err := tx.QueryRow(ctx, `
			SELECT COUNT(*) FROM dispatch_lines dl
			WHERE dl.tenant_id = current_tenant()
			  AND jsonb_array_length(dl.scans) = 0 AND dl.verified_at IS NULL
			  AND dl.dispatch_id = (SELECT dispatch_id FROM dispatch_lines
			                        WHERE tenant_id = current_tenant() AND id = $1)`,
			lineID).Scan(&remaining); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "verification failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "verification failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"ok": true, "sentUnscanned": !req.Unverify, "uncheckedRemaining": remaining,
		})
	}
}
