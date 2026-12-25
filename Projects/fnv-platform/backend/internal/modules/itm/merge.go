package itm

// Merging one item into another (ADR 0007 stage 6).
//
// Retirement-with-a-successor already moves marketplace codes across, but it
// deliberately leaves history where it is: past PO lines keep pointing at the
// retired item. That is right for a genuine succession — last season's SKU is
// not this season's — and wrong for a duplicate, where the two rows were never
// two products. Left split, the day requirement still shows "Green Chilli" and
// "Chilli Green" as separate lines and the buyer still buys twice.
//
// So a merge additionally repoints the demand. What it will NOT move is
// anything physical or financial: stock, purchases, packing, dispatch. An item
// carrying those is not a duplicate that slipped in, it is a product the
// warehouse has handled, and silently reattributing its history to another
// product is not a thing a merge button should be able to do. Those cases are
// refused with the reason, and retirement-with-a-successor remains available.

import (
	"context"
	"encoding/json"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/modules/pur"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

// mergeBlockers reports every reason this item may not be merged away, so the
// caller sees all of them at once rather than fixing one and hitting the next.
func mergeBlockers(ctx context.Context, tx pgx.Tx, from, to uuid.UUID) ([]string, error) {
	var blockers []string

	// Units must agree, or every po_lines.base_qty silently changes meaning:
	// 57 pieces read as 57 kilograms is not a rounding error.
	var fromUOM, toUOM, fromName, toName string
	if err := tx.QueryRow(ctx, `
		SELECT (SELECT base_uom FROM items WHERE tenant_id = current_tenant() AND id = $1),
		       (SELECT base_uom FROM items WHERE tenant_id = current_tenant() AND id = $2),
		       (SELECT name_en  FROM items WHERE tenant_id = current_tenant() AND id = $1),
		       (SELECT name_en  FROM items WHERE tenant_id = current_tenant() AND id = $2)`,
		from, to).Scan(&fromUOM, &toUOM, &fromName, &toName); err != nil {
		return nil, err
	}
	if fromUOM != toUOM {
		blockers = append(blockers, fromName+" is measured in "+fromUOM+" and "+toName+
			" in "+toUOM+"; merging would reinterpret every quantity")
	}

	// Anything the warehouse or the ledger has already acted on.
	checks := []struct {
		label string
		query string
	}{
		{"purchases recorded against it", `SELECT count(*) FROM purchase_lines WHERE tenant_id = current_tenant() AND item_id = $1`},
		{"work order lines", `SELECT count(*) FROM work_order_lines WHERE tenant_id = current_tenant() AND item_id = $1`},
		{"dispatch lines", `SELECT count(*) FROM dispatch_lines WHERE tenant_id = current_tenant() AND item_id = $1`},
	}
	for _, c := range checks {
		var n int
		if err := tx.QueryRow(ctx, c.query, from).Scan(&n); err != nil {
			return nil, err
		}
		if n > 0 {
			blockers = append(blockers, fromName+" has "+itoa(n)+" "+c.label)
		}
	}

	var bal string
	if err := tx.QueryRow(ctx, `
		SELECT COALESCE(SUM(cached_balance), 0)::text FROM ledger_accounts
		WHERE tenant_id = current_tenant() AND kind = 'stock_item'
		  AND split_part(key, '/', 1) = $1::text`, from).Scan(&bal); err != nil {
		return nil, err
	}
	if bal != "0" {
		blockers = append(blockers, fromName+" holds a stock balance of "+bal)
	}
	return blockers, nil
}

// mergeItem folds the item named in the path into the target, then retires it.
func mergeItem(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		from, err := uuid.Parse(chi.URLParam(r, "itemID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid item id")
			return
		}
		var req struct {
			TargetItemID uuid.UUID `json:"targetItemId"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.TargetItemID == uuid.Nil {
			httpapi.WriteError(w, http.StatusBadRequest, "targetItemId is required")
			return
		}
		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "merge failed")
			return
		}
		defer tx.Rollback(ctx)

		if why, err := successorOK(ctx, tx, from, req.TargetItemID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "merge failed")
			return
		} else if why != "" {
			httpapi.WriteError(w, http.StatusConflict, why)
			return
		}
		blockers, err := mergeBlockers(ctx, tx, from, req.TargetItemID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "merge failed")
			return
		}
		if len(blockers) > 0 {
			msg := "cannot merge: " + blockers[0]
			for _, b := range blockers[1:] {
				msg += "; " + b
			}
			msg += ". Retire it with a successor instead — that carries the codes across and leaves history where it is."
			httpapi.WriteError(w, http.StatusConflict, msg)
			return
		}

		links, aliases, err := moveCodesTo(ctx, tx, from, req.TargetItemID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "merge failed")
			return
		}

		// The demand itself. Without this the two items keep producing two
		// lines on the purchase list, which is the whole thing being fixed.
		// base_qty is already denominated in the shared base UOM (enforced
		// above), so the numbers carry over unchanged.
		tag, err := tx.Exec(ctx, `
			UPDATE po_lines SET item_id = $2
			WHERE tenant_id = current_tenant() AND item_id = $1`, from, req.TargetItemID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "merge failed")
			return
		}
		poLines := tag.RowsAffected()

		// Plan lines are derived; drop both sides' and let them regenerate off
		// the merged demand. Refuse rather than discard an operator's own
		// adjustment.
		var adjusted int
		if err := tx.QueryRow(ctx, `
			SELECT count(*) FROM purchase_plan_lines
			WHERE tenant_id = current_tenant() AND item_id = ANY($1) AND adjusted_qty IS NOT NULL`,
			[]uuid.UUID{from, req.TargetItemID}).Scan(&adjusted); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "merge failed")
			return
		}
		if adjusted > 0 {
			httpapi.WriteError(w, http.StatusConflict,
				"cannot merge: "+itoa(adjusted)+" purchase-plan line(s) carry a hand-entered quantity that would be lost; clear the adjustment first")
			return
		}
		if _, err := tx.Exec(ctx, `
			DELETE FROM purchase_plan_lines
			WHERE tenant_id = current_tenant() AND item_id = ANY($1)`,
			[]uuid.UUID{from, req.TargetItemID}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "merge failed")
			return
		}

		if _, err := tx.Exec(ctx, `
			UPDATE items SET status = 'inactive', updated_at = now()
			WHERE tenant_id = current_tenant() AND id = $1`, from); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "merge failed")
			return
		}

		// Rebuild the plan for every day this item had demand on, in the same
		// transaction. Deleting the plan lines and trusting "they regenerate on
		// the next import" leaves the buy list SILENTLY SHORT until something
		// happens to touch that date — the demand is not shown wrong, it is
		// absent, and a buyer working off the list under-buys with no clue.
		rows, err := tx.Query(ctx, `
			SELECT DISTINCT i.fulfilment_date::text
			FROM po_lines pl
			JOIN pos p ON p.tenant_id = pl.tenant_id AND p.id = pl.po_id AND p.status = 'active'
			JOIN indents i ON i.tenant_id = pl.tenant_id AND i.id = p.indent_id AND i.status = 'active'
			WHERE pl.tenant_id = current_tenant() AND pl.item_id = $1`, req.TargetItemID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "merge failed")
			return
		}
		var dates []string
		for rows.Next() {
			var day string
			if err := rows.Scan(&day); err != nil {
				rows.Close()
				httpapi.WriteError(w, http.StatusInternalServerError, "merge failed")
				return
			}
			dates = append(dates, day)
		}
		rows.Close()
		for _, day := range dates {
			if _, _, err := pur.GeneratePlanTx(ctx, tx, day); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "merge failed")
				return
			}
		}

		if err := audit.Record(ctx, tx, caller.UserID, "item.merged", "item", from.String(), nil,
			map[string]any{
				"intoItemId": req.TargetItemID, "linksMoved": links,
				"aliasesMoved": aliases, "poLinesMoved": poLines,
			}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "merge failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "merge failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"ok": true, "linksMoved": links, "aliasesMoved": aliases,
			"poLinesMoved": poLines, "plansRebuilt": len(dates),
		})
	}
}
