package itm

// Deleting an item.
//
// Only an item nothing has happened to can be deleted — one created by mistake,
// or mapped to the wrong thing and abandoned before any order touched it. The
// moment an item carries demand, purchases, stock, packing or dispatch, the
// delete is refused and named: those records point at it, and a database that
// lets a row vanish out from under its own history is not one anybody can
// reconcile afterwards. Deactivating keeps the history readable and takes the
// item out of every picker, which is what "remove it" almost always means.
//
// This mirrors the vendor rule (khata history blocks the delete, deactivate
// instead) so the two behave the same way for the same reason.

import (
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

func deleteItem(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		itemID, err := uuid.Parse(chi.URLParam(r, "itemID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid item id")
			return
		}
		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "item delete failed")
			return
		}
		defer tx.Rollback(ctx)

		var name string
		if err := tx.QueryRow(ctx, `SELECT name_en FROM items
			WHERE tenant_id = current_tenant() AND id = $1`, itemID).Scan(&name); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "item not found")
			return
		}

		// Everything that would be orphaned. Reported together so the operator
		// sees the whole reason at once instead of clearing one and hitting the
		// next.
		blockers := []string{}
		for _, c := range []struct{ label, query string }{
			{"ordered lines", `SELECT count(*) FROM po_lines WHERE tenant_id = current_tenant() AND item_id = $1`},
			{"purchase lines", `SELECT count(*) FROM purchase_lines WHERE tenant_id = current_tenant() AND item_id = $1`},
			{"work order lines", `SELECT count(*) FROM work_order_lines WHERE tenant_id = current_tenant() AND item_id = $1`},
			{"dispatch lines", `SELECT count(*) FROM dispatch_lines WHERE tenant_id = current_tenant() AND item_id = $1`},
		} {
			var n int
			if err := tx.QueryRow(ctx, c.query, itemID).Scan(&n); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "item delete failed")
				return
			}
			if n > 0 {
				blockers = append(blockers, itoa(n)+" "+c.label)
			}
		}
		var bal string
		if err := tx.QueryRow(ctx, `
			SELECT COALESCE(SUM(cached_balance), 0)::text FROM ledger_accounts
			WHERE tenant_id = current_tenant() AND kind = 'stock_item'
			  AND split_part(key, '/', 1) = $1::text`, itemID).Scan(&bal); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "item delete failed")
			return
		}
		if bal != "0" {
			blockers = append(blockers, "a stock balance of "+bal)
		}

		if len(blockers) > 0 {
			msg := name + " cannot be deleted — it has " + blockers[0]
			for _, b := range blockers[1:] {
				msg += ", " + b
			}
			msg += ". Deactivate it instead: that removes it from every picker and keeps its history readable."
			httpapi.WriteError(w, http.StatusConflict, msg)
			return
		}

		// Two things reference the item that are NOT history and must not block
		// a delete, because they are derived from it rather than evidence of it:
		//
		//   - buying-list lines are recomputed from demand. With no demand left
		//     they are stale rows describing a plan for an item nobody ordered.
		//   - a resolved quarantine row only points here to say "this code means
		//     that item". Deleting the item makes the statement false, so the
		//     code goes back to unmapped and reappears for mapping — which is
		//     the honest outcome when the thing it was mapped to never existed.
		//
		// Blocking on either made every mistakenly-created item permanently
		// undeletable, which is what "no proper delete option" actually meant.
		if _, err := tx.Exec(ctx, `
			DELETE FROM purchase_plan_lines
			WHERE tenant_id = current_tenant() AND item_id = $1`, itemID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "item delete failed")
			return
		}
		var reopened int64
		if tag, err := tx.Exec(ctx, `
			UPDATE quarantine_rows
			SET status = 'open', resolved_item_id = NULL, resolved_by = NULL, resolved_at = NULL
			WHERE tenant_id = current_tenant() AND resolved_item_id = $1`, itemID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "item delete failed")
			return
		} else {
			reopened = tag.RowsAffected()
		}

		// Channel links and aliases belong to the item and cascade with it;
		// nothing else references it by now.
		if _, err := tx.Exec(ctx, `
			DELETE FROM items WHERE tenant_id = current_tenant() AND id = $1`, itemID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "item delete failed")
			return
		}
		if err := audit.Record(ctx, tx, caller.UserID, "item.deleted", "item", itemID.String(),
			map[string]any{"nameEn": name}, nil); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "item delete failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "item delete failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"ok": true,
			// Said out loud: the codes this item was answering for are unmapped
			// again and will want a decision on the next import.
			"codesReopened": reopened,
		})
	}
}
