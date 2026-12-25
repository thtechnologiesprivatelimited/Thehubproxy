package ind

// Correcting an order line after the file has been imported.
//
// Until now an imported order was immutable: the only levers were re-importing
// the whole day or resolving quarantine. That leaves nowhere to go when a
// marketplace sends 8510 where it meant 85, when a line is matched to the wrong
// product, or when an order is cancelled after the file has landed — and every
// one of those has happened on this estate.
//
// Four things about how this is done, each of which could reasonably have gone
// the other way:
//
//   - THE DAY'S BUY LIST IS REBUILT, every time. An order line that changed
//     without the purchase plan following it is worse than no edit at all: the
//     screens would disagree with each other and only the ledger would be
//     right.
//
//   - base_qty IS RECOMPUTED, never scaled blindly. It is the converted figure
//     everything downstream sums; leaving it stale would keep the old demand
//     alive under a new number. For a quantity change the line's own conversion
//     ratio is preserved, which is exact. For an item change the NEW item's
//     conversions are applied, and if they cannot express the file's UOM the
//     edit is refused rather than guessed.
//
//   - RE-POINTING A LINE DOES NOT RE-MAP THE CODE. The channel code still
//     belongs to whatever item it was mapped to, so tomorrow's file goes to the
//     same place. That is deliberate — one wrong line is not evidence the
//     mapping is wrong — but it has to be said out loud, so the response says
//     it and the screen repeats it.
//
//   - A CLOSED DAY IS REFUSED. Closing is the point at which the day's numbers
//     become history that invoices and reports have been built on. Editing
//     behind that would change what was already reported, silently.

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/modules/pur"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

// orderLine is the line as it stands, with everything an edit needs to decide.
type orderLine struct {
	ID          uuid.UUID
	POID        uuid.UUID
	IndentID    uuid.UUID
	ChannelID   uuid.UUID
	StoreID     uuid.UUID
	ItemID      uuid.UUID
	ItemName    string
	ChannelCode string
	OrderedQty  dec.D
	UOM         string
	BaseQty     dec.D
	PurchaseUOM string
	Date        string
}

func loadOrderLine(ctx context.Context, tx pgx.Tx, lineID uuid.UUID) (orderLine, error) {
	var l orderLine
	l.ID = lineID
	err := tx.QueryRow(ctx, `
		SELECT pl.po_id, p.indent_id, i.channel_id, p.store_id, pl.item_id, it.name_en,
		       pl.channel_code, pl.ordered_qty, pl.uom, pl.base_qty,
		       COALESCE(pl.purchase_uom, ''), i.fulfilment_date::text
		FROM po_lines pl
		JOIN pos p     ON p.tenant_id = pl.tenant_id AND p.id = pl.po_id
		JOIN indents i ON i.tenant_id = p.tenant_id AND i.id = p.indent_id
		JOIN items it  ON it.tenant_id = pl.tenant_id AND it.id = pl.item_id
		WHERE pl.tenant_id = current_tenant() AND pl.id = $1`, lineID).
		Scan(&l.POID, &l.IndentID, &l.ChannelID, &l.StoreID, &l.ItemID, &l.ItemName,
			&l.ChannelCode, &l.OrderedQty, &l.UOM, &l.BaseQty, &l.PurchaseUOM, &l.Date)
	return l, err
}

// patchOrderLine changes an imported order line: its quantity, the item it is
// for, or the store that ordered it.
func patchOrderLine(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		lineID, err := uuid.Parse(chi.URLParam(r, "lineID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid line id")
			return
		}
		var req struct {
			OrderedQty *string    `json:"orderedQty"`
			ItemID     *uuid.UUID `json:"itemId"`
			StoreID    *uuid.UUID `json:"storeId"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "nothing to change")
			return
		}
		if req.OrderedQty == nil && req.ItemID == nil && req.StoreID == nil {
			httpapi.WriteError(w, http.StatusBadRequest, "nothing to change")
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "order edit failed")
			return
		}
		defer tx.Rollback(ctx)

		line, err := loadOrderLine(ctx, tx, lineID)
		if err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "order line not found")
			return
		}
		if closed, err := modules.DayClosed(ctx, tx, line.Date); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "order edit failed")
			return
		} else if closed {
			httpapi.WriteError(w, http.StatusConflict,
				"the day is closed — its orders are what the invoices and reports were built from (an Admin may reopen it)")
			return
		}

		before := map[string]any{
			"orderedQty": line.OrderedQty.String(), "itemId": line.ItemID,
			"storeId": line.StoreID, "baseQty": line.BaseQty.String(),
		}
		newItem, newQty, newBase := line.ItemID, line.OrderedQty, line.BaseQty
		newPurchaseUOM := line.PurchaseUOM
		notes := []string{}

		// --- the item this line is for -------------------------------------
		if req.ItemID != nil && *req.ItemID != line.ItemID {
			var baseUOM string
			var conversions []byte
			var crateKg *dec.D
			if err := tx.QueryRow(ctx, `
				SELECT base_uom, uom_conversions, crate_kg FROM items
				WHERE tenant_id = current_tenant() AND id = $1 AND status = 'active'`,
				*req.ItemID).Scan(&baseUOM, &conversions, &crateKg); err != nil {
				httpapi.WriteError(w, http.StatusBadRequest, "that item does not exist or is inactive")
				return
			}
			converted, ok := toBase(line.OrderedQty, line.UOM, baseUOM, conversions, crateKg)
			if !ok {
				httpapi.WriteError(w, http.StatusBadRequest,
					"\""+line.UOM+"\" means nothing to that item — add a conversion for it first, "+
						"or the order would carry a quantity in the wrong unit")
				return
			}
			newItem, newBase = *req.ItemID, converted
			// The buy unit came from the OLD item's mapping and says nothing
			// about the new one, so it is cleared rather than carried across
			// wearing a meaning it no longer has. Empty string, not NULL: the
			// column is NOT NULL and '' is what "the item's own unit" is
			// spelled as everywhere that reads it.
			newPurchaseUOM = ""
			notes = append(notes,
				"This changes today's order only. "+line.ChannelCode+" is still mapped to "+
					line.ItemName+", so the next file will match it there again — change the mapping if that is wrong.")
		}

		// --- the quantity ---------------------------------------------------
		if req.OrderedQty != nil {
			q, err := dec.New(*req.OrderedQty)
			if err != nil || q.IsNegative() {
				httpapi.WriteError(w, http.StatusBadRequest, "orderedQty must be a quantity of zero or more")
				return
			}
			// Preserve the line's own conversion ratio: exact, and immune to an
			// item's conversions having been edited since the import. Where the
			// item changed above, that conversion has already been applied to
			// the ORIGINAL quantity, so scale from there.
			if line.OrderedQty.IsPositive() {
				ratio := newBase.Div(line.OrderedQty)
				newBase = dec.Qty(q.Mul(ratio))
			} else {
				// A zero-quantity line has no ratio to preserve; the file's unit
				// is the only thing left to go on.
				newBase = dec.Qty(q)
			}
			newQty = q
		}

		// --- the store ------------------------------------------------------
		newPO := line.POID
		if req.StoreID != nil && *req.StoreID != line.StoreID {
			var storeChannel uuid.UUID
			if err := tx.QueryRow(ctx, `
				SELECT channel_id FROM stores
				WHERE tenant_id = current_tenant() AND id = $1 AND status = 'active'`,
				*req.StoreID).Scan(&storeChannel); err != nil {
				httpapi.WriteError(w, http.StatusBadRequest, "that store does not exist or is inactive")
				return
			}
			// A store belongs to exactly one channel, and the order came from
			// one channel's file. Moving a line across channels would put a
			// Blinkit order inside a Flipkart indent, which every downstream
			// screen reads by channel.
			if storeChannel != line.ChannelID {
				httpapi.WriteError(w, http.StatusBadRequest,
					"that store is on a different channel — an order can only move between stores of the channel that sent it")
				return
			}
			// One PO per (indent, store): find it or make it.
			err := tx.QueryRow(ctx, `
				SELECT id FROM pos
				WHERE tenant_id = current_tenant() AND indent_id = $1 AND store_id = $2`,
				line.IndentID, *req.StoreID).Scan(&newPO)
			if errors.Is(err, pgx.ErrNoRows) {
				newPO = uuid.New()
				if _, err := tx.Exec(ctx, `
					INSERT INTO pos (tenant_id, id, indent_id, store_id)
					VALUES (current_tenant(), $1, $2, $3)`,
					newPO, line.IndentID, *req.StoreID); err != nil {
					httpapi.WriteError(w, http.StatusInternalServerError, "order edit failed")
					return
				}
			} else if err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "order edit failed")
				return
			}
		}

		if _, err := tx.Exec(ctx, `
			UPDATE po_lines SET po_id = $2, item_id = $3, ordered_qty = $4, base_qty = $5, purchase_uom = $6
			WHERE tenant_id = current_tenant() AND id = $1`,
			lineID, newPO, newItem, newQty, newBase, newPurchaseUOM); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "order edit failed")
			return
		}

		warn, err := rebuildAfterOrderEdit(ctx, tx, line.Date)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "order edit failed")
			return
		}
		notes = append(notes, warn...)

		if err := audit.Record(ctx, tx, caller.UserID, "order_line.edited", "po_line", lineID.String(),
			before, map[string]any{"orderedQty": newQty.String(), "itemId": newItem,
				"baseQty": newBase.String(), "poId": newPO}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "order edit failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "order edit failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"ok": true, "orderedQty": newQty.String(), "baseQty": newBase.String(), "notes": notes,
		})
	}
}

// deleteOrderLine removes an order line — a marketplace cancellation after the
// file landed, or a row that should never have been there.
func deleteOrderLine(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		lineID, err := uuid.Parse(chi.URLParam(r, "lineID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid line id")
			return
		}
		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "order delete failed")
			return
		}
		defer tx.Rollback(ctx)

		line, err := loadOrderLine(ctx, tx, lineID)
		if err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "order line not found")
			return
		}
		if closed, err := modules.DayClosed(ctx, tx, line.Date); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "order delete failed")
			return
		} else if closed {
			httpapi.WriteError(w, http.StatusConflict,
				"the day is closed — its orders are what the invoices and reports were built from (an Admin may reopen it)")
			return
		}

		if _, err := tx.Exec(ctx, `
			DELETE FROM po_lines WHERE tenant_id = current_tenant() AND id = $1`, lineID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "order delete failed")
			return
		}
		notes, err := rebuildAfterOrderEdit(ctx, tx, line.Date)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "order delete failed")
			return
		}

		if err := audit.Record(ctx, tx, caller.UserID, "order_line.deleted", "po_line", lineID.String(),
			map[string]any{"itemId": line.ItemID, "itemName": line.ItemName,
				"orderedQty": line.OrderedQty.String(), "channelCode": line.ChannelCode}, nil); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "order delete failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "order delete failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "notes": notes})
	}
}

// rebuildAfterOrderEdit puts the day's buy list back in step with the orders,
// and reports anything downstream that the change has now outrun.
func rebuildAfterOrderEdit(ctx context.Context, tx pgx.Tx, date string) ([]string, error) {
	if _, _, err := pur.GeneratePlanTx(ctx, tx, date); err != nil {
		return nil, err
	}
	var notes []string

	// Work already assigned is not rolled back — a packer may be halfway
	// through it — but changing what was ordered after the packing plan was
	// built leaves the two disagreeing, and only somebody who knows why can
	// decide what to do about it.
	var workOrders int
	if err := tx.QueryRow(ctx, `
		SELECT COUNT(*) FROM work_orders
		WHERE tenant_id = current_tenant() AND fulfilment_date = $1::date
		  AND status <> 'cancelled'`, date).Scan(&workOrders); err != nil {
		return nil, err
	}
	if workOrders > 0 {
		notes = append(notes,
			"Packing work for this day was already generated and has NOT been changed. "+
				"Re-generate to pick this up, or adjust the work order by hand.")
	}

	var released bool
	if err := tx.QueryRow(ctx, `
		SELECT EXISTS (SELECT 1 FROM purchase_plan_releases
		               WHERE tenant_id = current_tenant() AND fulfilment_date = $1::date)`,
		date).Scan(&released); err != nil {
		return nil, err
	}
	if released {
		notes = append(notes,
			"The buying list for this day is already released, so buyers will see the new figure.")
	}
	return notes, nil
}
