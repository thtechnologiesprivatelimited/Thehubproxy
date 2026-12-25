package pck

// FR-PCK-03 (TC-PCK-03): cancelling a work order releases its unconsumed
// reservation back to usable stock. ReservedFor counts only assigned/in_progress
// lines, so flipping the still-open lines to cancelled frees the
// GREATEST(target − consumed, 0) they were holding — no ledger movement is
// needed. Lines already packed/labeled/segregated keep their status and packer
// attribution, and the goods they produced stay in the ledger's P bucket.

import (
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

// cancelWorkOrder cancels a work order and its open lines. Supervisor/Admin only
// (route Need = Full; a Packer has PCK=WriteOwn and is blocked).
func cancelWorkOrder(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		woID, err := uuid.Parse(chi.URLParam(r, "woID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid work order id")
			return
		}
		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "cancel failed")
			return
		}
		defer tx.Rollback(ctx)

		var status string
		if err := tx.QueryRow(ctx, `
			SELECT status FROM work_orders
			WHERE tenant_id = current_tenant() AND id = $1 FOR UPDATE`, woID).Scan(&status); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "work order not found")
			return
		}
		if status == "cancelled" {
			httpapi.WriteError(w, http.StatusConflict, "work order is already cancelled")
			return
		}

		// The reservation about to be released — the open lines' unconsumed
		// remainder — computed before the status flip for the response and audit.
		var released dec.D
		if err := tx.QueryRow(ctx, `
			SELECT COALESCE(SUM(GREATEST(l.target_qty - COALESCE(p.consumed, 0), 0)), 0)
			FROM work_order_lines l
			LEFT JOIN (
				SELECT work_order_line_id, SUM(input_qty) AS consumed
				FROM packing_records WHERE tenant_id = current_tenant()
				GROUP BY work_order_line_id
			) p ON p.work_order_line_id = l.id
			WHERE l.tenant_id = current_tenant() AND l.work_order_id = $1
			  AND l.status IN ('assigned', 'in_progress')`, woID).Scan(&released); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "cancel failed")
			return
		}

		if _, err := tx.Exec(ctx, `
			UPDATE work_orders SET status = 'cancelled', updated_at = now()
			WHERE tenant_id = current_tenant() AND id = $1`, woID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "cancel failed")
			return
		}
		tag, err := tx.Exec(ctx, `
			UPDATE work_order_lines SET status = 'cancelled'
			WHERE tenant_id = current_tenant() AND work_order_id = $1
			  AND status IN ('assigned', 'in_progress')`, woID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "cancel failed")
			return
		}
		linesCancelled := tag.RowsAffected()

		if err := audit.Record(ctx, tx, caller.UserID, "work_order.cancelled", "work_order", woID.String(),
			map[string]any{"status": status},
			map[string]any{"status": "cancelled", "releasedQty": released.String(), "linesCancelled": linesCancelled}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "cancel failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "cancel failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"ok": true, "released": released.String(), "linesCancelled": linesCancelled,
		})
	}
}
