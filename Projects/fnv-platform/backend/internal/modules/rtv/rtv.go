// Package rtv implements M13: receivings with typed remainders (FR-RTV-13),
// later damage notes within the configurable window with the over-return
// guard (FR-RTV-04/14), re-inspection routing good stock back to its grade
// and damage to wastage with video (FR-RTV-06/07/08), rupee loss with grade
// pricing and not-sent reported separately (FR-RTV-05, Q-03), and fill rate
// (FR-RTV-11). RTV wastage never feeds purchase-planning learning
// (FR-RTV-09): the learning job reads grading records only.
package rtv

import (
	"context"
	"encoding/json"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xuri/excelize/v2"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/modules/dsp"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/ledger"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

func Register(reg *httpapi.Registrar, d modules.Deps) {
	reg.Handle(httpapi.Route{
		Method: http.MethodPost, Pattern: "/dispatches/{dispatchID}/receivings", Module: rbac.RTV, Need: rbac.Write,
		Owner:   dsp.TripOwner(d, "dispatchID"),
		Handler: createReceiving(d),
	})
	reg.Handle(httpapi.Route{
		Method: http.MethodPost, Pattern: "/dispatches/{dispatchID}/rtv-notes", Module: rbac.RTV, Need: rbac.Write,
		Owner:   dsp.TripOwner(d, "dispatchID"),
		Handler: createRTVNote(d),
	})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/dispatches/{dispatchID}/rtv", Module: rbac.RTV, Need: rbac.Read, Handler: listRTV(d)})
	// The day's returned goods, unchecked first. The per-dispatch list above is
	// for reviewing one trip afterwards; this is for whoever is at the gate as
	// the vans come back, who knows the date and not the dispatch id. Without
	// it /reinspect had no caller at all, so returned stock was recorded and
	// then simply believed — never looked at.
	//
	// Needs Write, not Read: this is the whole day's returns across every trip,
	// so a Driver's WriteOwn — which resolves to "your own rows only" — would
	// either leak other drivers' trips and stores, or need a filter for a screen
	// no driver uses. Recording a return is the driver's job; checking it back
	// in is the gatekeeper's, and they hold RTV:Write.
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/rtv-lines/awaiting", Module: rbac.RTV, Need: rbac.Write, Handler: listAwaitingReinspection(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/rtv-lines/{lineID}/reinspect", Module: rbac.RTV, Need: rbac.Write, Handler: reinspect(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/loss", Module: rbac.RTV, Need: rbac.Read, Handler: lossReport(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/days/{date}/close", Module: rbac.RTV, Need: rbac.Full, Handler: closeDay(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/days/{date}/reopen", Module: rbac.RTV, Need: rbac.Full, Handler: reopenDay(d)})
	// Developer request #12: was the day actually served? Read live rather than
	// snapshotted at close — see fulfilment.go.
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/days/{date}/fulfilment", Module: rbac.RTV, Need: rbac.Write, Handler: fulfilmentReport(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/analytics/fill-rate", Module: rbac.ANL, Need: rbac.Read, Handler: fillRate(d)})
}

// wantsXLSX matches pur's ?export=xlsx export convention; the loss and
// fill-rate reports offer the same spreadsheet variant on their JSON routes,
// keeping each export's RBAC identical to its JSON sibling (loss stays
// rbac.RTV, fill-rate stays rbac.ANL).
func wantsXLSX(r *http.Request) bool { return r.URL.Query().Get("export") == "xlsx" }

// writeXLSX streams a single-sheet workbook whose cells are the exact strings
// the JSON report serialises (money NUMERIC(14,2), qty NUMERIC(14,3), both
// trimmed server-side). Filename is "<report>-<range>.xlsx".
func writeXLSX(w http.ResponseWriter, report, rangeLabel string, headers []string, rows [][]string) {
	f := excelize.NewFile()
	defer f.Close()
	sheet := f.GetSheetName(0)
	for i, h := range headers {
		cell, _ := excelize.CoordinatesToCellName(i+1, 1)
		_ = f.SetCellValue(sheet, cell, h)
	}
	for rowIdx, row := range rows {
		for colIdx, v := range row {
			cell, _ := excelize.CoordinatesToCellName(colIdx+1, rowIdx+2)
			_ = f.SetCellValue(sheet, cell, v)
		}
	}
	w.Header().Set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
	w.Header().Set("Content-Disposition", `attachment; filename="`+report+`-`+rangeLabel+`.xlsx"`)
	w.WriteHeader(http.StatusOK)
	_ = f.Write(w)
}

// billedRate is the grade-adjusted PO rate for a dispatch line (FR-GRD-02,
// A-01): the store's PO rate for the item, halved for grade B. Zero when the
// PO carried no rate (flagged upstream by Q-06 confirmation).
func billedRate(ctx context.Context, tx pgx.Tx, storeID, itemID uuid.UUID, date, grade string) (dec.D, error) {
	// Divided by the pack size, because every caller multiplies this by a return
	// quantity in BASE units — the same INSERT stamps uom from items.base_uom.
	// po_lines.rate is quoted per ORDER PACK, so returning 30 pieces of a
	// 3-piece pack booked a ₹750 loss where the truth was ₹250.
	var rate *dec.D
	err := tx.QueryRow(ctx, `
		SELECT MAX(pl.rate) / COALESCE(NULLIF(MAX(COALESCE(icl.pack_qty, 1)), 0), 1)
		FROM po_lines pl
		JOIN pos p ON p.tenant_id = pl.tenant_id AND p.id = pl.po_id AND p.status = 'active'
		JOIN indents i ON i.tenant_id = pl.tenant_id AND i.id = p.indent_id AND i.status = 'active'
		JOIN stores st ON st.tenant_id = p.tenant_id AND st.id = p.store_id
		LEFT JOIN item_channel_links icl
		       ON icl.tenant_id = pl.tenant_id AND icl.item_id = pl.item_id
		      AND icl.channel_id = st.channel_id AND icl.status = 'active'
		WHERE pl.tenant_id = current_tenant() AND p.store_id = $1 AND pl.item_id = $2
		  AND i.fulfilment_date = $3::date`,
		storeID, itemID, date).Scan(&rate)
	if err != nil || rate == nil {
		return dec.Zero, err
	}
	r := *rate
	if grade == "B" {
		r = r.Div(dec.FromInt(2))
	}
	return dec.Money(r), nil
}

type receivingLine struct {
	DispatchLineID  uuid.UUID `json:"dispatchLineId"`
	AcceptedQty     string    `json:"acceptedQty"`
	GateRejectedQty string    `json:"gateRejectedQty"`
	GateReasonCode  string    `json:"gateReasonCode"`
	NotSentQty      string    `json:"notSentQty"`
	// Short/not-sent lines carry their own reason (FR-RTV-13), distinct from the
	// gate-rejection reason.
	NotSentReasonCode string `json:"notSentReasonCode"`
}

// createReceiving records what the store accepted; the remainder MUST be
// typed as not-sent or rejected-at-gate so every dispatched kilo is accounted
// (FR-RTV-02/13). Gate rejections return on the vehicle into re-inspection.
func createReceiving(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		dispatchID, err := uuid.Parse(chi.URLParam(r, "dispatchID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid dispatch id")
			return
		}
		var req struct {
			StoreID           uuid.UUID       `json:"storeId"`
			AcknowledgmentRef string          `json:"acknowledgmentRef"`
			Lines             []receivingLine `json:"lines"`
			// Request #9: what the driver saw at the door. Optional — most
			// deliveries are unremarkable, and demanding proof for every one
			// would train people to photograph the floor.
			//
			// KNOWN GAP: a Driver cannot currently upload the photo. POST
			// /media is gated on GRD:Write and no driver role holds GRD (the
			// same reason a driver cannot read their own KYC). The note works
			// today and the media id is accepted from anyone who can upload;
			// driver-side capture needs the media permission model settled
			// first, which is a cross-cutting decision and not this handler's
			// to make quietly — widening GRD:Read is what guards KYC.
			ProofMediaID *uuid.UUID `json:"proofMediaId"`
			DriverNote   string     `json:"driverNote"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.StoreID == uuid.Nil || len(req.Lines) == 0 {
			httpapi.WriteError(w, http.StatusBadRequest, "storeId and lines are required")
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "receiving failed")
			return
		}
		defer tx.Rollback(ctx)

		var date string
		if err := tx.QueryRow(ctx, `
			SELECT fulfilment_date::text FROM dispatches
			WHERE tenant_id = current_tenant() AND id = $1 AND status = 'confirmed'`,
			dispatchID).Scan(&date); err != nil {
			httpapi.WriteError(w, http.StatusConflict, "dispatch not found or not confirmed")
			return
		}
		if closed, err := modules.DayClosed(ctx, tx, date); err != nil || closed {
			httpapi.WriteError(w, http.StatusConflict, "the day is closed; receivings are locked (Admin may reopen)")
			return
		}

		receivingID := uuid.New()
		if _, err := tx.Exec(ctx, `
			INSERT INTO receivings (tenant_id, id, dispatch_id, store_id, driver_user_id, acknowledgment_ref, proof_media_id, driver_note)
			VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7)`,
			receivingID, dispatchID, req.StoreID, caller.UserID, req.AcknowledgmentRef,
			req.ProofMediaID, req.DriverNote); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "receiving failed")
			return
		}
		noteID := uuid.New()
		noteCreated := false

		for _, l := range req.Lines {
			accepted, e1 := dec.New(orZero(l.AcceptedQty))
			rejected, e2 := dec.New(orZero(l.GateRejectedQty))
			notSent, e3 := dec.New(orZero(l.NotSentQty))
			if e1 != nil || e2 != nil || e3 != nil || accepted.IsNegative() || rejected.IsNegative() || notSent.IsNegative() {
				httpapi.WriteError(w, http.StatusBadRequest, "quantities must be non-negative numbers")
				return
			}
			var dispatched dec.D
			var itemID uuid.UUID
			var grade string
			if err := tx.QueryRow(ctx, `
				SELECT qty, item_id, grade FROM dispatch_lines
				WHERE tenant_id = current_tenant() AND id = $1 AND dispatch_id = $2 AND store_id = $3`,
				l.DispatchLineID, dispatchID, req.StoreID).Scan(&dispatched, &itemID, &grade); err != nil {
				httpapi.WriteError(w, http.StatusBadRequest, "dispatch line not found on this store")
				return
			}
			if !accepted.Add(rejected).Add(notSent).Equal(dispatched) {
				httpapi.WriteError(w, http.StatusBadRequest,
					"accepted + rejected-at-gate + not-sent must equal the dispatched "+dispatched.String())
				return
			}
			if rejected.IsPositive() && l.GateReasonCode == "" {
				httpapi.WriteError(w, http.StatusBadRequest, "gateReasonCode is required for rejected-at-gate quantities (quality, late, no space, other)")
				return
			}
			if notSent.IsPositive() && l.NotSentReasonCode == "" {
				httpapi.WriteError(w, http.StatusBadRequest, "notSentReasonCode is required for not-sent (short) quantities")
				return
			}

			if _, err := tx.Exec(ctx, `
				INSERT INTO receiving_lines (tenant_id, id, receiving_id, dispatch_line_id, accepted_qty)
				VALUES (current_tenant(), $1, $2, $3, $4)`,
				uuid.New(), receivingID, l.DispatchLineID, accepted); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "receiving failed")
				return
			}

			for typ, qty := range map[string]dec.D{"gate_rejected": rejected, "not_sent": notSent} {
				if !qty.IsPositive() {
					continue
				}
				if !noteCreated {
					if _, err := tx.Exec(ctx, `
						INSERT INTO rtv_notes (tenant_id, id, dispatch_id, store_id, source, created_by)
						VALUES (current_tenant(), $1, $2, $3, 'driver', $4)`,
						noteID, dispatchID, req.StoreID, caller.UserID); err != nil {
						httpapi.WriteError(w, http.StatusInternalServerError, "receiving failed")
						return
					}
					noteCreated = true
				}
				rate, err := billedRate(ctx, tx, req.StoreID, itemID, date, grade)
				if err != nil {
					httpapi.WriteError(w, http.StatusInternalServerError, "receiving failed")
					return
				}
				reason := ""
				if typ == "gate_rejected" {
					reason = l.GateReasonCode
				} else if typ == "not_sent" {
					reason = l.NotSentReasonCode
				}
				if _, err := tx.Exec(ctx, `
					INSERT INTO rtv_lines (tenant_id, id, rtv_note_id, dispatch_line_id, type, reason_code, qty, loss_value, uom)
					VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7,
					        COALESCE((SELECT i.base_uom FROM dispatch_lines dl
					                  JOIN items i ON i.tenant_id = dl.tenant_id AND i.id = dl.item_id
					                  WHERE dl.tenant_id = current_tenant() AND dl.id = $3), ''))`,
					uuid.New(), noteID, l.DispatchLineID, typ, reason, qty, dec.Money(qty.Mul(rate))); err != nil {
					httpapi.WriteError(w, http.StatusInternalServerError, "receiving failed")
					return
				}
			}
		}
		if err := audit.Record(ctx, tx, caller.UserID, "rtv.receiving_recorded", "dispatch", dispatchID.String(),
			nil, map[string]any{"receivingId": receivingID, "storeId": req.StoreID, "lines": len(req.Lines), "rtvNoteCreated": noteCreated}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "receiving failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "receiving failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{"receivingId": receivingID, "rtvNoteCreated": noteCreated})
	}
}

// createRTVNote records later store returns (damage claims) against a
// dispatch within the window (FR-RTV-14), guarded so cumulative returns per
// line never exceed the dispatched quantity (FR-RTV-04).
func createRTVNote(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		dispatchID, err := uuid.Parse(chi.URLParam(r, "dispatchID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid dispatch id")
			return
		}
		var req struct {
			StoreID uuid.UUID `json:"storeId"`
			Lines   []struct {
				DispatchLineID uuid.UUID  `json:"dispatchLineId"`
				Qty            string     `json:"qty"`
				ReasonCode     string     `json:"reasonCode"`
				VideoMediaID   *uuid.UUID `json:"videoMediaId"` // wastage proof (FR-RTV-05)
			} `json:"lines"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || len(req.Lines) == 0 {
			httpapi.WriteError(w, http.StatusBadRequest, "lines are required")
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "rtv failed")
			return
		}
		defer tx.Rollback(ctx)

		var date string
		var withinWindow bool
		if err := tx.QueryRow(ctx, `
			SELECT d.fulfilment_date::text,
			       d.confirmed_at >= now() - make_interval(days =>
			           COALESCE(NULLIF((t.config ->> 'rtv_window_days')::int, 0), 7))
			FROM dispatches d, tenants t
			WHERE d.tenant_id = current_tenant() AND d.id = $1 AND d.status = 'confirmed'
			  AND t.id = current_tenant()`,
			dispatchID).Scan(&date, &withinWindow); err != nil {
			httpapi.WriteError(w, http.StatusConflict, "dispatch not found or not confirmed")
			return
		}
		if !withinWindow {
			httpapi.WriteError(w, http.StatusConflict, "the RTV window for this dispatch has closed")
			return
		}

		noteID := uuid.New()
		if _, err := tx.Exec(ctx, `
			INSERT INTO rtv_notes (tenant_id, id, dispatch_id, store_id, source, created_by)
			VALUES (current_tenant(), $1, $2, $3, 'driver', $4)`,
			noteID, dispatchID, req.StoreID, caller.UserID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "rtv failed")
			return
		}
		for _, l := range req.Lines {
			qty, err := dec.New(l.Qty)
			if err != nil || !qty.IsPositive() {
				httpapi.WriteError(w, http.StatusBadRequest, "qty must be positive")
				return
			}
			var dispatched, returned dec.D
			var itemID, storeID uuid.UUID
			var grade string
			if err := tx.QueryRow(ctx, `
				SELECT dl.qty, dl.item_id, dl.store_id, dl.grade,
				       COALESCE((SELECT SUM(rl.qty) FROM rtv_lines rl
				                 WHERE rl.tenant_id = dl.tenant_id AND rl.dispatch_line_id = dl.id), 0)
				FROM dispatch_lines dl
				WHERE dl.tenant_id = current_tenant() AND dl.id = $1 AND dl.dispatch_id = $2`,
				l.DispatchLineID, dispatchID).Scan(&dispatched, &itemID, &storeID, &grade, &returned); err != nil {
				httpapi.WriteError(w, http.StatusBadRequest, "dispatch line not found")
				return
			}
			// FR-RTV-04: the error names dispatched and already-returned.
			if qty.Add(returned).GreaterThan(dispatched) {
				httpapi.WriteError(w, http.StatusConflict,
					"return exceeds the line: dispatched "+dispatched.String()+", already returned "+returned.String())
				return
			}
			rate, err := billedRate(ctx, tx, storeID, itemID, date, grade)
			if err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "rtv failed")
				return
			}
			if _, err := tx.Exec(ctx, `
				INSERT INTO rtv_lines (tenant_id, id, rtv_note_id, dispatch_line_id, type, reason_code, qty, loss_value, media_id, uom)
				VALUES (current_tenant(), $1, $2, $3, 'damaged', $4, $5, $6, $7,
				        COALESCE((SELECT i.base_uom FROM dispatch_lines dl
				                  JOIN items i ON i.tenant_id = dl.tenant_id AND i.id = dl.item_id
				                  WHERE dl.tenant_id = current_tenant() AND dl.id = $3), ''))`,
				uuid.New(), noteID, l.DispatchLineID, l.ReasonCode, qty, dec.Money(qty.Mul(rate)), l.VideoMediaID); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "rtv failed")
				return
			}
		}
		if err := audit.Record(ctx, tx, caller.UserID, "rtv.note_recorded", "dispatch", dispatchID.String(),
			nil, map[string]any{"rtvNoteId": noteID, "storeId": req.StoreID, "lines": len(req.Lines)}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "rtv failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "rtv failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{"rtvNoteId": noteID})
	}
}

// reinspect routes returned goods: good back to the line's grade in stock,
// damage to wastage with mandatory video (FR-RTV-06/07/08). Sums must match
// the RTV line quantity exactly.
func reinspect(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		lineID, err := uuid.Parse(chi.URLParam(r, "lineID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid line id")
			return
		}
		var req struct {
			GoodQty      string     `json:"goodQty"`
			WasteQty     string     `json:"wasteQty"`
			VideoMediaID *uuid.UUID `json:"videoMediaId"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid body")
			return
		}
		good, e1 := dec.New(orZero(req.GoodQty))
		waste, e2 := dec.New(orZero(req.WasteQty))
		if e1 != nil || e2 != nil || good.IsNegative() || waste.IsNegative() {
			httpapi.WriteError(w, http.StatusBadRequest, "quantities must be non-negative")
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "re-inspection failed")
			return
		}
		defer tx.Rollback(ctx)

		var qty dec.D
		var typ string
		var itemID uuid.UUID
		var grade string
		var alreadyGood *dec.D
		if err := tx.QueryRow(ctx, `
			SELECT rl.qty, rl.type, dl.item_id, dl.grade, rl.reinspect_good_qty
			FROM rtv_lines rl
			JOIN dispatch_lines dl ON dl.tenant_id = rl.tenant_id AND dl.id = rl.dispatch_line_id
			WHERE rl.tenant_id = current_tenant() AND rl.id = $1 FOR UPDATE OF rl`,
			lineID).Scan(&qty, &typ, &itemID, &grade, &alreadyGood); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "rtv line not found")
			return
		}
		if typ == "not_sent" {
			httpapi.WriteError(w, http.StatusConflict, "not-sent lines have no physical return to inspect")
			return
		}
		if alreadyGood != nil {
			httpapi.WriteError(w, http.StatusConflict, "this line is already re-inspected")
			return
		}
		if !good.Add(waste).Equal(qty) {
			httpapi.WriteError(w, http.StatusBadRequest,
				"good + waste must equal the returned "+qty.String())
			return
		}
		if waste.IsPositive() {
			if req.VideoMediaID == nil {
				httpapi.WriteError(w, http.StatusBadRequest, "wastage from re-inspection requires video evidence")
				return
			}
			var exists bool
			if err := tx.QueryRow(ctx, `
				SELECT EXISTS (SELECT 1 FROM media_assets
				WHERE tenant_id = current_tenant() AND id = $1 AND kind = 'wastage_video')`,
				*req.VideoMediaID).Scan(&exists); err != nil || !exists {
				httpapi.WriteError(w, http.StatusBadRequest, "videoMediaId must reference an uploaded wastage video")
				return
			}
		}

		if good.IsPositive() {
			if err := ledger.Post(ctx, tx, ledger.Posting{
				Account: ledger.Account{Kind: ledger.StockItem, Key: itemID.String() + "/" + grade},
				Delta:   good, RefType: "rtv_return", RefID: lineID.String(), CreatedBy: caller.UserID,
			}); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "re-inspection failed")
				return
			}
		}
		if waste.IsPositive() {
			if _, err := tx.Exec(ctx, `
				INSERT INTO wastage_records (tenant_id, id, source, ref_id, item_id, qty, media_id)
				VALUES (current_tenant(), $1, 'rtv', $2, $3, $4, $5)`,
				uuid.New(), lineID, itemID, waste, req.VideoMediaID); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "re-inspection failed")
				return
			}
		}
		if _, err := tx.Exec(ctx, `
			UPDATE rtv_lines SET reinspect_good_qty = $2, reinspect_waste_qty = $3, media_id = COALESCE($4, media_id)
			WHERE tenant_id = current_tenant() AND id = $1`,
			lineID, good, waste, req.VideoMediaID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "re-inspection failed")
			return
		}
		// FR-USR-06: re-inspection splits a return into resaleable stock and
		// written-off waste and posts both to the ledger, so it is exactly the
		// kind of mutating decision the Admin audit log exists to hold. Every
		// other RTV write recorded one; this path did not.
		if err := audit.Record(ctx, tx, caller.UserID, "rtv.reinspected", "rtv_line", lineID.String(),
			map[string]any{"returnedQty": qty.String()},
			map[string]any{
				"goodQty":      good.String(),
				"wasteQty":     waste.String(),
				"videoMediaId": req.VideoMediaID,
			}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "re-inspection failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "re-inspection failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}

// listRTV returns a dispatch's return lines with their re-inspection state —
// the supervisor's re-inspection work list.
func listRTV(d modules.Deps) http.HandlerFunc {
	type line struct {
		ID          uuid.UUID `json:"id"`
		Type        string    `json:"type"`
		ReasonCode  string    `json:"reasonCode"`
		Qty         string    `json:"qty"`
		NameEn      string    `json:"nameEn"`
		Grade       string    `json:"grade"`
		StoreCode   string    `json:"storeCode"`
		LossValue   *string   `json:"lossValue"`
		Reinspected bool      `json:"reinspected"`
		// FR-RTV-03: the unit the return was stated in.
		UOM string `json:"uom"`
		// FR-RTV-01: the store's acknowledgement of the delivery this line came
		// back from, and what they accepted. Both were written and never read.
		AcknowledgmentRef string  `json:"acknowledgmentRef"`
		AcceptedQty       *string `json:"acceptedQty"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		dispatchID, err := uuid.Parse(chi.URLParam(r, "dispatchID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid dispatch id")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "rtv list failed")
			return
		}
		defer tx.Rollback(r.Context())
		rows, err := tx.Query(r.Context(), `
			SELECT rl.id, rl.type, rl.reason_code, trim_scale(rl.qty)::text,
			       i.name_en, dl.grade, s.store_code, trim_scale(rl.loss_value)::text,
			       rl.reinspect_good_qty IS NOT NULL,
			       COALESCE(NULLIF(rl.uom, ''), i.base_uom),
			       COALESCE(rcvh.acknowledgment_ref, ''),
			       trim_scale(rcv.accepted_qty)::text
			FROM rtv_lines rl
			JOIN rtv_notes n ON n.tenant_id = rl.tenant_id AND n.id = rl.rtv_note_id
			JOIN dispatch_lines dl ON dl.tenant_id = rl.tenant_id AND dl.id = rl.dispatch_line_id
			JOIN items i ON i.tenant_id = rl.tenant_id AND i.id = dl.item_id
			JOIN stores s ON s.tenant_id = rl.tenant_id AND s.id = n.store_id
			LEFT JOIN receiving_lines rcv
			       ON rcv.tenant_id = rl.tenant_id AND rcv.dispatch_line_id = rl.dispatch_line_id
			LEFT JOIN receivings rcvh
			       ON rcvh.tenant_id = rcv.tenant_id AND rcvh.id = rcv.receiving_id
			WHERE rl.tenant_id = current_tenant() AND n.dispatch_id = $1
			ORDER BY n.created_at, rl.type`, dispatchID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "rtv list failed")
			return
		}
		defer rows.Close()
		out := []line{}
		for rows.Next() {
			var l line
			// 12 columns selected, 12 Scan targets.
			if err := rows.Scan(&l.ID, &l.Type, &l.ReasonCode, &l.Qty, &l.NameEn, &l.Grade,
				&l.StoreCode, &l.LossValue, &l.Reinspected,
				&l.UOM, &l.AcknowledgmentRef, &l.AcceptedQty); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "rtv list failed")
				return
			}
			out = append(out, l)
		}

		// FR-RTV-01 expects the accepted quantity per DISPATCHED line to be
		// visible on the web. `lines` above only ever holds lines that came
		// BACK, so a trip delivered in full renders as an empty page — which
		// reads as "the screen is broken", not as "nothing was returned".
		// `deliveries` is the whole trip: every dispatched line, what the store
		// signed for, and what (if anything) came back off it.
		type delivery struct {
			DispatchLineID    uuid.UUID `json:"dispatchLineId"`
			StoreCode         string    `json:"storeCode"`
			NameEn            string    `json:"nameEn"`
			Grade             string    `json:"grade"`
			DispatchedQty     string    `json:"dispatchedQty"`
			AcceptedQty       *string   `json:"acceptedQty"`
			ReturnedQty       string    `json:"returnedQty"`
			AcknowledgmentRef string    `json:"acknowledgmentRef"`
			// Request #9: what the driver attached at this store, if anything.
			ProofMediaID *uuid.UUID `json:"proofMediaId"`
			DriverNote   string     `json:"driverNote"`
		}
		drows, err := tx.Query(r.Context(), `
			SELECT dl.id, s.store_code, i.name_en, dl.grade,
			       trim_scale(dl.qty)::text,
			       trim_scale(rcv.accepted_qty)::text,
			       trim_scale(COALESCE(ret.qty, 0))::text,
			       COALESCE(rcvh.acknowledgment_ref, ''),
			       rcvh.proof_media_id, COALESCE(rcvh.driver_note, '')
			FROM dispatch_lines dl
			JOIN stores s ON s.tenant_id = dl.tenant_id AND s.id = dl.store_id
			JOIN items i ON i.tenant_id = dl.tenant_id AND i.id = dl.item_id
			LEFT JOIN receiving_lines rcv
			       ON rcv.tenant_id = dl.tenant_id AND rcv.dispatch_line_id = dl.id
			LEFT JOIN receivings rcvh
			       ON rcvh.tenant_id = rcv.tenant_id AND rcvh.id = rcv.receiving_id
			LEFT JOIN (
			       SELECT dispatch_line_id, SUM(qty) AS qty
			       FROM rtv_lines WHERE tenant_id = current_tenant()
			       GROUP BY dispatch_line_id
			) ret ON ret.dispatch_line_id = dl.id
			WHERE dl.tenant_id = current_tenant() AND dl.dispatch_id = $1
			ORDER BY s.store_code, i.name_en`, dispatchID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "rtv list failed")
			return
		}
		defer drows.Close()
		deliveries := []delivery{}
		for drows.Next() {
			var dv delivery
			// 10 columns selected, 10 Scan targets.
			if err := drows.Scan(&dv.DispatchLineID, &dv.StoreCode, &dv.NameEn, &dv.Grade,
				&dv.DispatchedQty, &dv.AcceptedQty, &dv.ReturnedQty, &dv.AcknowledgmentRef,
				&dv.ProofMediaID, &dv.DriverNote); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "rtv list failed")
				return
			}
			deliveries = append(deliveries, dv)
		}

		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"lines": out, "deliveries": deliveries})
	}
}

// lossReport aggregates damage loss per channel with not-sent value separate
// (FR-RTV-05, Q-03 interim).
func lossReport(d modules.Deps) http.HandlerFunc {
	type row struct {
		Channel      string `json:"channel"`
		NameEn       string `json:"nameEn"`
		DamageLoss   string `json:"damageLoss"`
		NotSentValue string `json:"notSentValue"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		date := r.URL.Query().Get("date")
		if date == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "date is required")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "loss report failed")
			return
		}
		defer tx.Rollback(r.Context())

		rows, err := tx.Query(r.Context(), `
			SELECT c.code, it.name_en,
			       trim_scale(COALESCE(SUM(rl.loss_value) FILTER (WHERE rl.type IN ('damaged', 'gate_rejected')), 0))::text,
			       trim_scale(COALESCE(SUM(rl.loss_value) FILTER (WHERE rl.type = 'not_sent'), 0))::text
			FROM rtv_lines rl
			JOIN rtv_notes n ON n.tenant_id = rl.tenant_id AND n.id = rl.rtv_note_id
			JOIN dispatches dsp ON dsp.tenant_id = rl.tenant_id AND dsp.id = n.dispatch_id
			JOIN stores s ON s.tenant_id = rl.tenant_id AND s.id = n.store_id
			JOIN channels c ON c.tenant_id = rl.tenant_id AND c.id = s.channel_id
			JOIN dispatch_lines dl ON dl.tenant_id = rl.tenant_id AND dl.id = rl.dispatch_line_id
			JOIN items it ON it.tenant_id = rl.tenant_id AND it.id = dl.item_id
			WHERE rl.tenant_id = current_tenant() AND dsp.fulfilment_date = $1::date
			GROUP BY c.code, it.name_en ORDER BY c.code, it.name_en`, date)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "loss report failed")
			return
		}
		defer rows.Close()
		out := []row{}
		for rows.Next() {
			var l row
			if err := rows.Scan(&l.Channel, &l.NameEn, &l.DamageLoss, &l.NotSentValue); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "loss report failed")
				return
			}
			out = append(out, l)
		}
		if wantsXLSX(r) {
			rows := make([][]string, len(out))
			for i, l := range out {
				rows[i] = []string{l.Channel, l.NameEn, l.DamageLoss, l.NotSentValue}
			}
			writeXLSX(w, "loss", date,
				[]string{"Channel", "Item", "Damage Loss", "Not-Sent Value"}, rows)
			return
		}
		closed, err := modules.DayClosed(r.Context(), tx, date)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "loss report failed")
			return
		}
		// FR-RTV-12/14: the day's loss is provisional while any of its confirmed
		// dispatches still has an open RTV window (later returns can still land),
		// and final once every window has elapsed.
		var windowOpen bool
		if err := tx.QueryRow(r.Context(), `
			SELECT COALESCE(bool_or(
				d.confirmed_at + make_interval(days => (
					SELECT COALESCE(NULLIF((config ->> 'rtv_window_days')::int, 0), 7)
					FROM tenants WHERE id = current_tenant())) > now()
			), FALSE)
			FROM dispatches d
			WHERE d.tenant_id = current_tenant() AND d.fulfilment_date = $1::date AND d.status = 'confirmed'`,
			date).Scan(&windowOpen); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "loss report failed")
			return
		}
		status := "final"
		if windowOpen {
			status = "provisional"
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"date": date, "channels": out, "closed": closed, "status": status})
	}
}

// fillRate per store and channel (FR-RTV-11): accepted delivered / ordered,
// where accepted = dispatched − not-sent − rejected-at-gate.
func fillRate(d modules.Deps) http.HandlerFunc {
	type row struct {
		Channel   string `json:"channel"`
		StoreCode string `json:"storeCode"`
		NameEn    string `json:"nameEn"`
		Ordered   string `json:"ordered"`
		Delivered string `json:"delivered"`
		FillPct   string `json:"fillPct"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		df := modules.ParseDateFilter(r)
		label := df.From
		switch {
		case df.IsAllTime():
			label = "all"
		case df.To != df.From:
			label = df.From + "_" + df.To
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "fill rate failed")
			return
		}
		defer tx.Rollback(r.Context())

		rows, err := tx.Query(r.Context(), `
			WITH ordered AS (
				SELECT p.store_id, pl.item_id, SUM(to_item_unit(pl.base_qty, pl.purchase_uom, itu.base_uom, itu.uom_conversions)) AS qty
				FROM po_lines pl
				JOIN pos p ON p.tenant_id = pl.tenant_id AND p.id = pl.po_id AND p.status = 'active'
				JOIN indents i ON i.tenant_id = pl.tenant_id AND i.id = p.indent_id AND i.status = 'active'
				JOIN items itu ON itu.tenant_id = pl.tenant_id AND itu.id = pl.item_id
				WHERE pl.tenant_id = current_tenant()
				  AND ($1 = '' OR i.fulfilment_date >= $1::date)
				  AND ($2 = '' OR i.fulfilment_date <= $2::date)
				GROUP BY p.store_id, pl.item_id
			), dispatched AS (
				SELECT dl.store_id, dl.item_id, SUM(dl.qty) AS qty
				FROM dispatch_lines dl
				JOIN dispatches dsp ON dsp.tenant_id = dl.tenant_id AND dsp.id = dl.dispatch_id
				WHERE dl.tenant_id = current_tenant()
				  AND ($1 = '' OR dsp.fulfilment_date >= $1::date)
				  AND ($2 = '' OR dsp.fulfilment_date <= $2::date)
				  AND dsp.status = 'confirmed'
				GROUP BY dl.store_id, dl.item_id
			), undelivered AS (
				SELECT n.store_id, dl.item_id, SUM(rl.qty) AS qty
				FROM rtv_lines rl
				JOIN rtv_notes n ON n.tenant_id = rl.tenant_id AND n.id = rl.rtv_note_id
				JOIN dispatch_lines dl ON dl.tenant_id = rl.tenant_id AND dl.id = rl.dispatch_line_id
				JOIN dispatches dsp ON dsp.tenant_id = rl.tenant_id AND dsp.id = n.dispatch_id
				WHERE rl.tenant_id = current_tenant()
				  AND ($1 = '' OR dsp.fulfilment_date >= $1::date)
				  AND ($2 = '' OR dsp.fulfilment_date <= $2::date)
				  AND rl.type IN ('not_sent', 'gate_rejected')
				GROUP BY n.store_id, dl.item_id
			)
			SELECT c.code, s.store_code, it.name_en,
			       trim_scale(o.qty)::text,
			       trim_scale(COALESCE(d.qty, 0) - COALESCE(u.qty, 0))::text,
			       trim_scale(ROUND(100 * (COALESCE(d.qty, 0) - COALESCE(u.qty, 0)) / NULLIF(o.qty, 0), 2))::text
			FROM ordered o
			JOIN stores s ON s.tenant_id = current_tenant() AND s.id = o.store_id
			JOIN channels c ON c.tenant_id = current_tenant() AND c.id = s.channel_id
			JOIN items it ON it.tenant_id = current_tenant() AND it.id = o.item_id
			LEFT JOIN dispatched d ON d.store_id = o.store_id AND d.item_id = o.item_id
			LEFT JOIN undelivered u ON u.store_id = o.store_id AND u.item_id = o.item_id
			ORDER BY ROUND(100 * (COALESCE(d.qty, 0) - COALESCE(u.qty, 0)) / NULLIF(o.qty, 0), 2) ASC NULLS LAST, c.code, s.store_code`, df.From, df.To)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "fill rate failed")
			return
		}
		defer rows.Close()
		out := []row{}
		for rows.Next() {
			var f row
			if err := rows.Scan(&f.Channel, &f.StoreCode, &f.NameEn, &f.Ordered, &f.Delivered, &f.FillPct); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "fill rate failed")
				return
			}
			out = append(out, f)
		}
		if wantsXLSX(r) {
			rows := make([][]string, len(out))
			for i, f := range out {
				rows[i] = []string{f.Channel, f.StoreCode, f.NameEn, f.Ordered, f.Delivered, f.FillPct}
			}
			writeXLSX(w, "fill-rate", label,
				[]string{"Channel", "Store", "Item", "Ordered", "Delivered", "Fill %"}, rows)
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"from": df.From, "to": df.To, "rows": out})
	}
}

func orZero(s string) string {
	if s == "" {
		return "0"
	}
	return s
}

// closeDay locks the day's dispatch and receiving records (FR-RTV-12); loss
// stays provisional while any dispatch's RTV window remains open.
func closeDay(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		date := chi.URLParam(r, "date")
		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "close failed")
			return
		}
		defer tx.Rollback(ctx)
		if _, err := tx.Exec(ctx, `
			INSERT INTO day_closes (tenant_id, fulfilment_date, closed_by)
			VALUES (current_tenant(), $1::date, $2)
			ON CONFLICT (tenant_id, fulfilment_date)
			DO UPDATE SET closed_by = $2, closed_at = now(), reopened_by = NULL, reopened_at = NULL`,
			date, caller.UserID); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "close failed; check the date")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "close failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"closed": date})
	}
}

// reopenDay is the audited Admin correction path (FR-RTV-12).
func reopenDay(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		date := chi.URLParam(r, "date")
		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "reopen failed")
			return
		}
		defer tx.Rollback(ctx)
		tag, err := tx.Exec(ctx, `
			UPDATE day_closes SET reopened_by = $2, reopened_at = now()
			WHERE tenant_id = current_tenant() AND fulfilment_date = $1::date AND reopened_at IS NULL`,
			date, caller.UserID)
		if err != nil || tag.RowsAffected() == 0 {
			httpapi.WriteError(w, http.StatusNotFound, "the day is not closed")
			return
		}
		if err := audit.Record(ctx, tx, caller.UserID, "day.reopened", "day", date, nil, nil); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "reopen failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "reopen failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"reopened": date})
	}
}
