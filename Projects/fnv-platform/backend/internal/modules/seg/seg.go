// Package seg implements M11: store-wise segregation after packing —
// confirm/adjust quantities with audit and PO reconciliation (FR-SEG-03/05),
// and the completion gate that dispatch will honor (FR-SEG-06).
package seg

import (
	"encoding/json"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/ledger"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

func Register(reg *httpapi.Registrar, d modules.Deps) {
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/segregation", Module: rbac.SEG, Need: rbac.Read, Handler: view(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/segregation/over-reserved", Module: rbac.SEG, Need: rbac.Read, Handler: overReserved(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPatch, Pattern: "/segregation/lines/{lineID}", Module: rbac.SEG, Need: rbac.Write, Handler: confirmLine(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/segregation/lines/{lineID}/split", Module: rbac.SEG, Need: rbac.Write, Handler: splitLine(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/segregation/stores/{storeID}/complete", Module: rbac.SEG, Need: rbac.Write, Handler: completeStore(d)})
}

// view groups lines by store with per-line delta against the store's PO
// quantity (FR-SEG-05) and per-store completion state.
func view(d modules.Deps) http.HandlerFunc {
	type line struct {
		ID           uuid.UUID `json:"id"`
		ItemID       uuid.UUID `json:"itemId"`
		NameEn       string    `json:"nameEn"`
		BaseUOM      string    `json:"baseUom"`
		Grade        string    `json:"grade"`
		PackedQty    string    `json:"packedQty"`
		ConfirmedQty *string   `json:"confirmedQty"`
		PackCount    *int      `json:"packCount"`
		LabelStatus  string    `json:"labelStatus"` // printed | queued | none
		Status       string    `json:"status"`
		POQty        string    `json:"poQty"`
		Delta        string    `json:"delta"` // segregated − PO, flagged when nonzero
	}
	type store struct {
		StoreID   uuid.UUID `json:"storeId"`
		StoreCode string    `json:"storeCode"`
		Channel   string    `json:"channel"`
		Complete  bool      `json:"complete"`
		// FR-SEG-06: completing a store with unconfirmed lines needs a reason.
		// It was recorded and audited but never returned, so the override was
		// invisible to the next person looking at the board.
		OverrideReason *string    `json:"overrideReason"`
		CompletedBy    *string    `json:"completedBy"`
		CompletedAt    *time.Time `json:"completedAt"`
		Lines          []line     `json:"lines"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		date := r.URL.Query().Get("date")
		if date == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "date is required")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "segregation failed")
			return
		}
		defer tx.Rollback(r.Context())

		orderBy := "st.store_code, i.name_en"
		switch r.URL.Query().Get("sort") {
		case "channel":
			orderBy = "c.code, st.store_code, i.name_en"
		case "item":
			orderBy = "i.name_en, st.store_code"
		}
		rows, err := tx.Query(r.Context(), `
			SELECT sl.id, sl.store_id, st.store_code, c.code, sl.item_id, i.name_en, i.base_uom, sl.grade,
			       trim_scale(sl.packed_qty)::text, trim_scale(sl.confirmed_qty)::text, sl.status,
			       wol.pack_count,
			       COALESCE((SELECT CASE WHEN bool_or(pj.status = 'printed') THEN 'printed'
			                            WHEN count(*) > 0 THEN 'queued' ELSE 'none' END
			                 FROM print_jobs pj
			                 WHERE pj.tenant_id = sl.tenant_id AND pj.work_order_line_id = sl.work_order_line_id), 'none'),
			       trim_scale(COALESCE(po.qty, 0))::text,
			       comp.store_id IS NOT NULL, comp.override_reason, cu.name, comp.completed_at
			FROM segregation_lines sl
			JOIN stores st ON st.tenant_id = sl.tenant_id AND st.id = sl.store_id
			JOIN channels c ON c.tenant_id = st.tenant_id AND c.id = st.channel_id
			JOIN items i ON i.tenant_id = sl.tenant_id AND i.id = sl.item_id
			JOIN work_order_lines wol ON wol.tenant_id = sl.tenant_id AND wol.id = sl.work_order_line_id
			LEFT JOIN segregation_completions comp
			       ON comp.tenant_id = sl.tenant_id AND comp.fulfilment_date = sl.fulfilment_date
			      AND comp.store_id = sl.store_id
			LEFT JOIN users cu ON cu.tenant_id = comp.tenant_id AND cu.id = comp.completed_by
			LEFT JOIN (
				SELECT p.store_id, pl.item_id, SUM(to_item_unit(pl.base_qty, pl.purchase_uom, itu.base_uom, itu.uom_conversions)) AS qty
				FROM po_lines pl
				JOIN pos p ON p.tenant_id = pl.tenant_id AND p.id = pl.po_id AND p.status = 'active'
				JOIN indents ind ON ind.tenant_id = pl.tenant_id AND ind.id = p.indent_id AND ind.status = 'active'
				JOIN items itu ON itu.tenant_id = pl.tenant_id AND itu.id = pl.item_id
				WHERE pl.tenant_id = current_tenant() AND ind.fulfilment_date = $1::date
				GROUP BY p.store_id, pl.item_id
			) po ON po.store_id = sl.store_id AND po.item_id = sl.item_id
			WHERE sl.tenant_id = current_tenant() AND sl.fulfilment_date = $1::date
			ORDER BY `+orderBy, date)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "segregation failed")
			return
		}
		defer rows.Close()

		byStore := map[uuid.UUID]*store{}
		var order []uuid.UUID
		// Segregated total per store+item, summed across grades (see below).
		type storeItem struct {
			store uuid.UUID
			item  uuid.UUID
		}
		segregated := map[storeItem]dec.D{}
		for rows.Next() {
			var s store
			var l line
			// 18 columns selected, 18 Scan targets — keep in lockstep.
			if err := rows.Scan(&l.ID, &s.StoreID, &s.StoreCode, &s.Channel, &l.ItemID, &l.NameEn, &l.BaseUOM, &l.Grade,
				&l.PackedQty, &l.ConfirmedQty, &l.Status, &l.PackCount, &l.LabelStatus, &l.POQty,
				&s.Complete, &s.OverrideReason, &s.CompletedBy, &s.CompletedAt); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "segregation failed")
				return
			}
			effective := l.PackedQty
			if l.ConfirmedQty != nil {
				effective = *l.ConfirmedQty
			}
			// Delta is filled in below, once every grade of this item is known.
			existing, ok := byStore[s.StoreID]
			if !ok {
				s.Lines = []line{}
				byStore[s.StoreID] = &s
				order = append(order, s.StoreID)
				existing = &s
			}
			existing.Lines = append(existing.Lines, l)
			segregated[storeItem{s.StoreID, l.ItemID}] =
				segregated[storeItem{s.StoreID, l.ItemID}].Add(dec.MustNew(effective))
		}

		// FR-SEG-05: the PO asks for an item, not for a grade — grading is our
		// internal split. Comparing each grade line against the item's WHOLE PO
		// flagged a store that matched perfectly: a 50 kg PO segregated as 30 A
		// + 20 B showed −20 on one line and −30 on the other. Measure the item
		// across its grades and report that one delta on each of its lines.
		for _, id := range order {
			st := byStore[id]
			for i := range st.Lines {
				total := segregated[storeItem{id, st.Lines[i].ItemID}]
				st.Lines[i].Delta = total.Sub(dec.MustNew(st.Lines[i].POQty)).String()
			}
		}

		out := make([]store, 0, len(order))
		for _, id := range order {
			out = append(out, *byStore[id])
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"stores": out})
	}
}

// confirmLine confirms (or adjusts) a segregation quantity; adjustments away
// from the packed quantity are audit-logged (FR-SEG-03).
func confirmLine(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		lineID, err := uuid.Parse(chi.URLParam(r, "lineID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid line id")
			return
		}
		var req struct {
			ConfirmedQty string `json:"confirmedQty"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid body")
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "confirmation failed")
			return
		}
		defer tx.Rollback(ctx)

		var packed dec.D
		var itemID uuid.UUID
		var itemName, ddate, status string
		var priorConfirmed *dec.D
		if err := tx.QueryRow(ctx, `
			SELECT sl.packed_qty, sl.item_id, i.name_en, sl.fulfilment_date::text, sl.status, sl.confirmed_qty
			FROM segregation_lines sl
			JOIN items i ON i.tenant_id = sl.tenant_id AND i.id = sl.item_id
			WHERE sl.tenant_id = current_tenant() AND sl.id = $1 FOR UPDATE`, lineID).
			Scan(&packed, &itemID, &itemName, &ddate, &status, &priorConfirmed); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "segregation line not found")
			return
		}
		// A closed day freezes the segregation set, matching dispatch/receiving.
		if closed, err := modules.DayClosed(ctx, tx, ddate); err != nil || closed {
			httpapi.WriteError(w, http.StatusConflict, "the day is closed; segregation is locked (Admin may reopen)")
			return
		}
		confirmed := packed
		if req.ConfirmedQty != "" {
			c, err := dec.New(req.ConfirmedQty)
			if err != nil || c.IsNegative() {
				httpapi.WriteError(w, http.StatusBadRequest, "confirmedQty must be a non-negative number")
				return
			}
			confirmed = dec.Qty(c)
		}

		// Reserve against packed stock (ADR 0005). Lock the item's P account row
		// first — the same row dispatch will debit — so two confirms of the same
		// item cannot both pass a stale check. Credit this line's own prior
		// reservation so re-confirming or adjusting down is never blocked by
		// stock it already holds.
		pBalance, err := ledger.LockBalance(ctx, tx, ledger.Account{Kind: ledger.StockItem, Key: itemID.String() + "/P"})
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "confirmation failed")
			return
		}
		reserved, err := reservedPacked(ctx, tx, itemID, lineID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "confirmation failed")
			return
		}
		ownPrior := dec.Zero
		if status == "confirmed" && priorConfirmed != nil {
			ownPrior = *priorConfirmed
		}
		free := unreserved(pBalance, reserved, ownPrior)
		if confirmed.GreaterThan(free) {
			httpapi.WriteError(w, http.StatusConflict,
				"only "+dec.Qty(free).String()+" of "+itemName+" is packed and unclaimed; this line asks for "+confirmed.String())
			return
		}

		if _, err := tx.Exec(ctx, `
			UPDATE segregation_lines SET confirmed_qty = $2, status = 'confirmed'
			WHERE tenant_id = current_tenant() AND id = $1`, lineID, confirmed); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "confirmation failed")
			return
		}
		if !confirmed.Equal(packed) {
			if err := audit.Record(ctx, tx, caller.UserID, "segregation.adjusted", "segregation_line", lineID.String(),
				map[string]any{"packed": packed.String()},
				map[string]any{"confirmed": confirmed.String()}); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "confirmation failed")
				return
			}
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "confirmation failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}

// splitLine moves quantity from one store's segregation line to another store
// (FR-SEG-03): the source line shrinks and the destination store's line for the
// same item+grade+date grows (created if absent), so each store's per-line PO
// delta stays correct. Re-allocating changes a store's total, so a touched
// destination line returns to pending for re-confirmation. The move is audited.
func splitLine(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		lineID, err := uuid.Parse(chi.URLParam(r, "lineID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid line id")
			return
		}
		var req struct {
			ToStoreID uuid.UUID `json:"toStoreId"`
			Qty       string    `json:"qty"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.ToStoreID == uuid.Nil {
			httpapi.WriteError(w, http.StatusBadRequest, "toStoreId and qty are required")
			return
		}
		qty, err := dec.New(req.Qty)
		if err != nil || !qty.IsPositive() {
			httpapi.WriteError(w, http.StatusBadRequest, "qty must be a positive number")
			return
		}
		qty = dec.Qty(qty)

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "split failed")
			return
		}
		defer tx.Rollback(ctx)

		var srcStore, itemID, woLineID uuid.UUID
		var grade, date string
		var packed dec.D
		var confirmed *dec.D
		if err := tx.QueryRow(ctx, `
			SELECT store_id, item_id, grade, work_order_line_id, fulfilment_date::text, packed_qty, confirmed_qty
			FROM segregation_lines WHERE tenant_id = current_tenant() AND id = $1 FOR UPDATE`,
			lineID).Scan(&srcStore, &itemID, &grade, &woLineID, &date, &packed, &confirmed); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "segregation line not found")
			return
		}
		if req.ToStoreID == srcStore {
			httpapi.WriteError(w, http.StatusBadRequest, "cannot split a line to its own store")
			return
		}
		effective := packed
		if confirmed != nil {
			effective = *confirmed
		}
		if qty.GreaterThan(effective) {
			httpapi.WriteError(w, http.StatusBadRequest, "split of "+qty.String()+" exceeds the line's "+effective.String())
			return
		}
		var toExists bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (SELECT 1 FROM stores WHERE tenant_id = current_tenant() AND id = $1)`,
			req.ToStoreID).Scan(&toExists); err != nil || !toExists {
			httpapi.WriteError(w, http.StatusBadRequest, "destination store not found")
			return
		}

		// Shrink the source (both packed and confirmed when set).
		if _, err := tx.Exec(ctx, `
			UPDATE segregation_lines
			SET packed_qty = packed_qty - $2,
			    confirmed_qty = CASE WHEN confirmed_qty IS NOT NULL THEN confirmed_qty - $2 ELSE NULL END
			WHERE tenant_id = current_tenant() AND id = $1`, lineID, qty); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "split failed")
			return
		}

		// Grow the destination store's line for the same item+grade+date, or
		// create it; either way it returns to pending for re-confirmation.
		tag, err := tx.Exec(ctx, `
			UPDATE segregation_lines
			SET packed_qty = packed_qty + $5, status = 'pending', confirmed_qty = NULL
			WHERE tenant_id = current_tenant() AND fulfilment_date = $1::date
			  AND store_id = $2 AND item_id = $3 AND grade = $4`,
			date, req.ToStoreID, itemID, grade, qty)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "split failed")
			return
		}
		if tag.RowsAffected() == 0 {
			if _, err := tx.Exec(ctx, `
				INSERT INTO segregation_lines
					(tenant_id, id, fulfilment_date, store_id, item_id, grade, work_order_line_id, packed_qty, status)
				VALUES (current_tenant(), $1, $2::date, $3, $4, $5, $6, $7, 'pending')`,
				uuid.New(), date, req.ToStoreID, itemID, grade, woLineID, qty); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "split failed")
				return
			}
		}

		if err := audit.Record(ctx, tx, caller.UserID, "segregation.split", "segregation_line", lineID.String(),
			map[string]any{"fromStore": srcStore.String(), "qty": effective.String()},
			map[string]any{"toStore": req.ToStoreID.String(), "movedQty": qty.String(), "remaining": effective.Sub(qty).String()}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "split failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "split failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"ok": true, "movedQty": qty.String(), "toStoreId": req.ToStoreID,
		})
	}
}

// completeStore marks a store loadable at dispatch — only when every line is
// confirmed, unless an override reason is supplied and recorded (FR-SEG-06).
func completeStore(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		storeID, err := uuid.Parse(chi.URLParam(r, "storeID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid store id")
			return
		}
		var req struct {
			Date           string `json:"date"`
			OverrideReason string `json:"overrideReason"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Date == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "date is required")
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "completion failed")
			return
		}
		defer tx.Rollback(ctx)

		var pending int
		if err := tx.QueryRow(ctx, `
			SELECT COUNT(*) FROM segregation_lines
			WHERE tenant_id = current_tenant() AND fulfilment_date = $1::date
			  AND store_id = $2 AND status = 'pending'`, req.Date, storeID).Scan(&pending); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "completion failed")
			return
		}
		var override any
		if pending > 0 {
			if req.OverrideReason == "" {
				httpapi.WriteError(w, http.StatusConflict,
					itoa(pending)+" line(s) are unconfirmed; confirm them or supply an overrideReason")
				return
			}
			override = req.OverrideReason
			if err := audit.Record(ctx, tx, caller.UserID, "segregation.completion_override", "store", storeID.String(),
				map[string]any{"pendingLines": pending}, map[string]any{"reason": req.OverrideReason}); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "completion failed")
				return
			}
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO segregation_completions (tenant_id, fulfilment_date, store_id, override_reason, completed_by)
			VALUES (current_tenant(), $1::date, $2, $3, $4)
			ON CONFLICT (tenant_id, fulfilment_date, store_id) DO NOTHING`,
			req.Date, storeID, override, caller.UserID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "completion failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "completion failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}

func itoa(n int) string {
	b, _ := json.Marshal(n)
	return string(b)
}
