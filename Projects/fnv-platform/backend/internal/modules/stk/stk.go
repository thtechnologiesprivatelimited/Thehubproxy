// Package stk implements M6 core: goods receipt against the indent with
// tare-based net computation, draft/confirm semantics (khata and stock post
// only at confirmation, FR-STK-01/02/03), the excess-to-stock split, and the
// stock views. Stock counts (FR-STK-12) follow with the stock-count mobile
// flow.
package stk

import (
	"context"
	"encoding/json"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/ledger"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/storage"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

func Register(reg *httpapi.Registrar, d modules.Deps, store storage.Store) {
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/stock-ins", Module: rbac.STK, Need: rbac.Write, Handler: createStockIn(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/stock-ins/{stockInID}/confirm", Module: rbac.STK, Need: rbac.Write, Handler: confirmStockIn(d)})
	// Request #6. The gate itself is a Supervisor act (STK:Write) — it is the
	// person at goods-in, not the Admin. The PROOF is STK:Full, i.e. Admin
	// only, which is what "proof viewable by Admin only, denied to other roles"
	// requires and what the GRD-scoped /media route could not give.
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/stock-ins/{stockInID}/gate", Module: rbac.STK, Need: rbac.Write, Handler: gateStockIn(d, store)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/stock-ins/{stockInID}/proof", Module: rbac.STK, Need: rbac.Full, Handler: gateProof(d, store)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/stock-ins/gate-mismatches", Module: rbac.STK, Need: rbac.Full, Handler: gateMismatches(d)})
	// The Gate Pass. Receiving is one act by the gatekeeper: what was bought is
	// already known, so the list is work rather than a blank form. See
	// gatepass.go for why the old draft step is gone.
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/gate-pass", Module: rbac.STK, Need: rbac.Read, Handler: listAwaiting(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/gate-pass/{purchaseLineID}", Module: rbac.STK, Need: rbac.Write, Handler: receiveAtGate(d, store)})
	// Raising a ticket is part of receiving; DECIDING one is the Admin's, which
	// is what STK Full means here — a gatekeeper must not settle their own
	// discrepancy.
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/goods-in-tickets", Module: rbac.STK, Need: rbac.Read, Handler: listTickets(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/goods-in-tickets/{ticketID}/decide", Module: rbac.STK, Need: rbac.Full, Handler: decideTicket(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/goods-in-tickets/{ticketID}/photos", Module: rbac.STK, Need: rbac.Full, Handler: ticketPhotos(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/goods-in-tickets/{ticketID}/photos/{mediaID}", Module: rbac.STK, Need: rbac.Full, Handler: ticketPhoto(d, store)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/stock-ins", Module: rbac.STK, Need: rbac.Read, Handler: listStockIns(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/stock/current", Module: rbac.STK, Need: rbac.Read, Handler: currentStock(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/stock/vs-indent", Module: rbac.STK, Need: rbac.Read, Handler: vsIndent(d)})
	// Manual adjustment is Admin only (Need Full → Supervisor's STK=Write is
	// blocked, FR-STK-06); the physical count runs on mobile as Supervisor
	// (Need Write, FR-STK-12). Both share applyStockDelta (see adjust.go).
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/stock/adjustments", Module: rbac.STK, Need: rbac.Full, Handler: adjustStock(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/stock/adjustments", Module: rbac.STK, Need: rbac.Read, Handler: listAdjustments(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/stock/counts", Module: rbac.STK, Need: rbac.Write, Handler: countStock(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/stock/lots", Module: rbac.STK, Need: rbac.Read, Handler: stockLots(d)})
}

// createStockIn records a draft receipt. Net quantity: direct, or gross minus
// crate tare (FR-STK-01, FR-CRT-10). Nothing posts until confirmation.
func createStockIn(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			FulfilmentDate string     `json:"fulfilmentDate"`
			VendorID       uuid.UUID  `json:"vendorId"`
			PurchaseLineID *uuid.UUID `json:"purchaseLineId"`
			ItemID         uuid.UUID  `json:"itemId"`
			GrossQty       *string    `json:"grossQty"`
			CrateCount     int        `json:"crateCount"`
			// Total weight of the empties actually on the scale. Crates are not
			// all one weight in practice, and asset_type_config holds a single
			// tare per type — so a mixed load cannot be expressed as a count.
			// When present this replaces crateCount × tare; crateCount is still
			// recorded, because what the vendor is owed back is a count.
			TareQty     *string `json:"tareQty"`
			NetQty      *string `json:"netQty"`
			Rate        string  `json:"rate"`
			CratesTaken int     `json:"cratesTaken"` // only without a purchase line
			// FR-PUR-13: acknowledges a plausibility deviation. Without it an
			// out-of-band receipt is rejected with the deviations listed.
			Confirmed bool `json:"confirmed"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.VendorID == uuid.Nil || req.ItemID == uuid.Nil {
			httpapi.WriteError(w, http.StatusBadRequest, "vendorId and itemId are required")
			return
		}
		if _, err := time.Parse("2006-01-02", req.FulfilmentDate); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "fulfilmentDate must be yyyy-mm-dd")
			return
		}
		rate, err := dec.New(req.Rate)
		if err != nil || !rate.IsPositive() {
			httpapi.WriteError(w, http.StatusBadRequest, "rate must be a positive number")
			return
		}
		rate = dec.Money(rate)

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "stock-in failed")
			return
		}
		defer tx.Rollback(ctx)

		var gross *dec.D
		var net dec.D
		switch {
		case req.NetQty != nil:
			n, err := dec.New(*req.NetQty)
			if err != nil || !n.IsPositive() {
				httpapi.WriteError(w, http.StatusBadRequest, "netQty must be a positive number")
				return
			}
			net = dec.Qty(n)
		case req.GrossQty != nil:
			g, err := dec.New(*req.GrossQty)
			if err != nil || !g.IsPositive() || req.CrateCount < 0 {
				httpapi.WriteError(w, http.StatusBadRequest, "grossQty must be positive")
				return
			}
			var deduct dec.D
			if req.TareQty != nil {
				t, err := dec.New(*req.TareQty)
				if err != nil || t.IsNegative() {
					httpapi.WriteError(w, http.StatusBadRequest, "tareQty must be zero or a positive number")
					return
				}
				deduct = dec.Qty(t)
			} else {
				var tare dec.D
				if err := tx.QueryRow(ctx, `
					SELECT COALESCE((SELECT tare_weight_kg FROM asset_type_config
					                 WHERE tenant_id = current_tenant() AND asset_type = 'crate'), 0)`).Scan(&tare); err != nil {
					httpapi.WriteError(w, http.StatusInternalServerError, "stock-in failed")
					return
				}
				deduct = tare.Mul(dec.FromInt(int64(req.CrateCount)))
			}
			gd := dec.Qty(g)
			gross = &gd
			net = dec.Qty(g.Sub(deduct))
			if !net.IsPositive() {
				httpapi.WriteError(w, http.StatusBadRequest, "net quantity after tare deduction must be positive; check the gross weight and the crate weight")
				return
			}
		default:
			httpapi.WriteError(w, http.StatusBadRequest, "provide netQty (weighed loose) or grossQty with crateCount")
			return
		}

		if req.PurchaseLineID != nil {
			var linked *uuid.UUID
			if err := tx.QueryRow(ctx, `
				SELECT stock_in_id FROM purchase_lines
				WHERE tenant_id = current_tenant() AND id = $1`, *req.PurchaseLineID).Scan(&linked); err != nil {
				httpapi.WriteError(w, http.StatusBadRequest, "purchase line not found")
				return
			}
			if linked != nil {
				httpapi.WriteError(w, http.StatusConflict, "this purchase line already has a stock-in")
				return
			}
			req.CratesTaken = 0 // crates were captured on the purchase entry
		}

		// FR-PUR-13 plausibility, same contract the purchase entry uses: an
		// out-of-band receipt must be confirmed explicitly, and the confirmation
		// is recorded so it can be reviewed. Without this a 400 kg receipt
		// against a 200 kg single-entry maximum saved silently.
		var bandMin, bandMax, maxQty *dec.D
		if err := tx.QueryRow(ctx, `
			SELECT rate_band_min, rate_band_max, max_entry_qty FROM items
			WHERE tenant_id = current_tenant() AND id = $1 AND status = 'active'`,
			req.ItemID).Scan(&bandMin, &bandMax, &maxQty); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "unknown item")
			return
		}
		// A bound of zero is not a bound. Nothing is bought for free, so a
		// max of 0 would put EVERY rate "above the band" and a min of 0 can
		// never be undercut — an item whose bands were cleared to 0 rather
		// than blank would flag every entry forever, with no way to satisfy
		// it. Treat a non-positive bound as absent.
		if bandMin != nil && !bandMin.IsPositive() {
			bandMin = nil
		}
		if bandMax != nil && !bandMax.IsPositive() {
			bandMax = nil
		}
		if maxQty != nil && !maxQty.IsPositive() {
			maxQty = nil
		}
		var deviations []string
		if bandMin != nil && rate.LessThan(*bandMin) {
			deviations = append(deviations, "rate "+rate.String()+" is below the plausible band (min "+bandMin.String()+")")
		}
		if bandMax != nil && rate.GreaterThan(*bandMax) {
			deviations = append(deviations, "rate "+rate.String()+" is above the plausible band (max "+bandMax.String()+")")
		}
		if maxQty != nil && net.GreaterThan(*maxQty) {
			deviations = append(deviations, "quantity "+net.String()+" exceeds the single-entry maximum "+maxQty.String())
		}
		if len(deviations) > 0 && !req.Confirmed {
			httpapi.WriteJSON(w, http.StatusUnprocessableEntity, map[string]any{
				"error":                "entry outside plausible ranges; confirm to proceed",
				"requiresConfirmation": true,
				"deviations":           deviations,
			})
			return
		}
		var devJSON []byte
		if len(deviations) > 0 {
			devJSON, _ = json.Marshal(map[string]any{"deviations": deviations, "confirmedBy": caller.UserID})
		}

		// The excess split (FR-STK-02): stocked beyond the indent requirement
		// goes to general stock; recomputed at confirmation as well.
		excess, err := excessFor(ctx, tx, req.FulfilmentDate, req.ItemID, net)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "stock-in failed")
			return
		}

		id := uuid.New()
		if _, err := tx.Exec(ctx, `
			INSERT INTO stock_ins (tenant_id, id, fulfilment_date, vendor_id, purchase_line_id, item_id,
				gross_qty, crate_count, qty, rate, excess_qty, crates_taken, created_by, deviation)
			VALUES (current_tenant(), $1, $2::date, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
			id, req.FulfilmentDate, req.VendorID, req.PurchaseLineID, req.ItemID,
			gross, req.CrateCount, net, rate, excess, req.CratesTaken, caller.UserID, devJSON); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "stock-in failed; check references")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "stock-in failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{
			"id": id, "netQty": net.String(), "excessQty": excess.String(),
		})
	}
}

func excessFor(ctx context.Context, tx pgx.Tx, date string, itemID uuid.UUID, net dec.D) (dec.D, error) {
	var requirement, stocked dec.D
	err := tx.QueryRow(ctx, `
		SELECT
			COALESCE((SELECT SUM(to_item_unit(pl.base_qty, pl.purchase_uom, itu.base_uom, itu.uom_conversions))
				FROM po_lines pl
				JOIN pos p ON p.tenant_id = pl.tenant_id AND p.id = pl.po_id AND p.status = 'active'
				JOIN indents i ON i.tenant_id = pl.tenant_id AND i.id = p.indent_id AND i.status = 'active'
				JOIN items itu ON itu.tenant_id = pl.tenant_id AND itu.id = pl.item_id
				WHERE pl.tenant_id = current_tenant() AND pl.item_id = $1 AND i.fulfilment_date = $2::date), 0),
			COALESCE((SELECT SUM(qty) FROM stock_ins
				WHERE tenant_id = current_tenant() AND item_id = $1
				  AND fulfilment_date = $2::date AND status = 'confirmed'), 0)`,
		itemID, date).Scan(&requirement, &stocked)
	if err != nil {
		return dec.Zero, err
	}
	after := stocked.Add(net)
	over := after.Sub(requirement)
	if over.IsNegative() {
		over = dec.Zero
	}
	already := stocked.Sub(requirement)
	if already.IsNegative() {
		already = dec.Zero
	}
	return dec.Qty(over.Sub(already)), nil
}

// confirmStockIn posts everything atomically: the khata credit (FR-VND-04,
// only now per FR-STK-03), the ungraded stock movement, the purchase-line
// link, and crates taken when the receipt has no source purchase entry.
func confirmStockIn(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		stockInID, err := uuid.Parse(chi.URLParam(r, "stockInID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid stock-in id")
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

		var vendorID, itemID uuid.UUID
		var purchaseLineID *uuid.UUID
		var qty, rate dec.D
		var gatedAt *string
		var cratesTaken int
		var status, date string
		if err := tx.QueryRow(ctx, `
			SELECT vendor_id, item_id, purchase_line_id, qty, rate, crates_taken, status,
			       fulfilment_date::text, gate_at::text
			FROM stock_ins WHERE tenant_id = current_tenant() AND id = $1 FOR UPDATE`,
			stockInID).Scan(&vendorID, &itemID, &purchaseLineID, &qty, &rate, &cratesTaken, &status,
			&date, &gatedAt); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "stock-in not found")
			return
		}
		if status != "draft" {
			httpapi.WriteError(w, http.StatusConflict, "stock-in is already confirmed")
			return
		}

		// Request #6: nothing enters stock that nobody counted. This is the
		// acceptance criterion "stock-in cannot complete without the gate step",
		// and it is checked here rather than in the client because the client is
		// exactly what a skimmer would work around.
		if gatedAt == nil {
			httpapi.WriteError(w, http.StatusConflict,
				"this receipt has not been through the goods-in gate — someone must verify what actually arrived before it can enter stock")
			return
		}

		// Recompute the excess split against the current confirmed total.
		excess, err := excessFor(ctx, tx, date, itemID, qty)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "confirmation failed")
			return
		}

		amount := dec.Money(qty.Mul(rate))
		postings := []ledger.Posting{
			{
				Account: ledger.Account{Kind: ledger.VendorKhata, Key: vendorID.String()},
				Delta:   amount, RefType: "stock_in", RefID: stockInID.String(),
				Meta: map[string]any{"qty": qty.String(), "rate": rate.String()}, CreatedBy: caller.UserID,
			},
			{
				// Received stock lands in grade A (no ungraded staging) — see the
				// gate-pass receipt. Down-grading to B is a later stock-screen action.
				Account: ledger.Account{Kind: ledger.StockItem, Key: itemID.String() + "/A"},
				Delta:   qty, RefType: "stock_in", RefID: stockInID.String(), CreatedBy: caller.UserID,
			},
		}
		if purchaseLineID == nil && cratesTaken > 0 {
			postings = append(postings, ledger.Posting{
				Account: ledger.Account{Kind: ledger.CrateVendor, Key: vendorID.String() + "/crate"},
				Delta:   dec.FromInt(int64(cratesTaken)),
				RefType: "stock_in", RefID: stockInID.String(), CreatedBy: caller.UserID,
			})
		}
		if err := ledger.Post(ctx, tx, postings...); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "confirmation failed")
			return
		}
		if _, err := tx.Exec(ctx, `
			UPDATE stock_ins SET status = 'confirmed', confirmed_at = now(), excess_qty = $2
			WHERE tenant_id = current_tenant() AND id = $1`, stockInID, excess); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "confirmation failed")
			return
		}
		if purchaseLineID != nil {
			if _, err := tx.Exec(ctx, `
				UPDATE purchase_lines SET stock_in_id = $2
				WHERE tenant_id = current_tenant() AND id = $1`, *purchaseLineID, stockInID); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "confirmation failed")
				return
			}
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "confirmation failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"ok": true, "khataCredit": amount.String(), "excessQty": excess.String(),
		})
	}
}

// listStockIns is the mobile work list: today's receipts with their grading
// state, so the grading screen knows what is pending.
func listStockIns(d modules.Deps) http.HandlerFunc {
	type row struct {
		ID     uuid.UUID `json:"id"`
		ItemID uuid.UUID `json:"itemId"`
		NameEn string    `json:"nameEn"`
		NameHi string    `json:"nameHi"`
		Vendor string    `json:"vendorName"`
		Qty    string    `json:"qty"`
		// The unit that quantity is in — the item's own.
		//
		// It was never sent, so the grading screen had nothing to print and
		// hardcoded "kg". Right for most produce and wrong for everything
		// counted: 36 avocados showed as "36 kg" on the phone, which is the
		// same number wearing another unit's label.
		BaseUOM string `json:"baseUom"`
		// Category drives the filter above the grading queue, the same one the
		// buying and stock screens use.
		Category  string `json:"category"`
		Rate      string `json:"rate"`
		Status    string `json:"status"`
		Graded    bool   `json:"graded"`
		ExcessQty string `json:"excessQty"`
		// Improvement #9: the app needs to know whether a receipt is waiting
		// for its gate check, and whether THIS user is allowed to do it — the
		// person who recorded it is not. Without both, the screen shows a live
		// "Receive & confirm" on a receipt the server will refuse.
		Gated        bool `json:"gated"`
		RecordedByMe bool `json:"recordedByMe"`
		// FR-PUR-13: set when the operator confirmed an out-of-band receipt, so
		// the entry can be flagged for Admin review.
		Deviation json.RawMessage `json:"deviation"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		date := r.URL.Query().Get("date")
		if date == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "date is required")
			return
		}
		caller, _ := httpapi.IdentityFromContext(r.Context())
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "list failed")
			return
		}
		defer tx.Rollback(r.Context())

		rows, err := tx.Query(r.Context(), `
			SELECT s.id, s.item_id, i.name_en, i.name_hi, v.name,
			       trim_scale(s.qty)::text, i.base_uom, i.category,
			       trim_scale(s.rate)::text, s.status,
			       EXISTS (SELECT 1 FROM grading_records g
			               WHERE g.tenant_id = s.tenant_id AND g.stock_in_id = s.id AND g.status = 'active'),
			       trim_scale(s.excess_qty)::text, s.deviation,
			       s.gate_at IS NOT NULL, s.created_by = $2
			FROM stock_ins s
			JOIN items i ON i.tenant_id = s.tenant_id AND i.id = s.item_id
			JOIN vendors v ON v.tenant_id = s.tenant_id AND v.id = s.vendor_id
			WHERE s.tenant_id = current_tenant() AND s.fulfilment_date = $1::date
			ORDER BY s.created_at`, date, caller.UserID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "list failed")
			return
		}
		defer rows.Close()
		out := []row{}
		for rows.Next() {
			var s row
			// 15 columns selected, 15 Scan targets — keep in lockstep.
			if err := rows.Scan(&s.ID, &s.ItemID, &s.NameEn, &s.NameHi, &s.Vendor,
				&s.Qty, &s.BaseUOM, &s.Category, &s.Rate, &s.Status, &s.Graded, &s.ExcessQty,
				&s.Deviation, &s.Gated, &s.RecordedByMe); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "list failed")
				return
			}
			out = append(out, s)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"stockIns": out})
	}
}

// currentStock is per item per grade, straight from the ledger (FR-STK-05:
// the ledger sum is the only source of on-hand stock).
func currentStock(d modules.Deps) http.HandlerFunc {
	type row struct {
		ItemID uuid.UUID `json:"itemId"`
		NameEn string    `json:"nameEn"`
		// Every quantity below is denominated in this unit. Without it the
		// admin has nothing to print but a guess, and a count of avocados
		// gets labelled kg.
		BaseUOM string `json:"baseUom"`
		// Category drives the filter at the top of the stock list, the same way
		// it does on the buying screen. Read from the item rather than a fixed
		// list, so a category added in the admin appears without a release.
		Category string `json:"category"`
		// The item's other units, as {unit: factor-to-base}. A counter holding
		// four trays of avocado should be able to say "4 tray" rather than
		// converting 80 pieces in their head at 5am.
		UOMConversions json.RawMessage   `json:"uomConversions"`
		ByGrade        map[string]string `json:"byGrade"`
		Total          string            `json:"total"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "stock load failed")
			return
		}
		defer tx.Rollback(r.Context())

		rows, err := tx.Query(r.Context(), `
			SELECT split_part(a.key, '/', 1)::uuid, i.name_en, i.base_uom,
			       i.category, i.uom_conversions,
			       split_part(a.key, '/', 2), trim_scale(a.cached_balance)::text
			FROM ledger_accounts a
			JOIN items i ON i.tenant_id = a.tenant_id AND i.id = split_part(a.key, '/', 1)::uuid
			WHERE a.tenant_id = current_tenant() AND a.kind = 'stock_item' AND a.cached_balance <> 0
			ORDER BY i.name_en`)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "stock load failed")
			return
		}
		defer rows.Close()
		byItem := map[uuid.UUID]*row{}
		var order []uuid.UUID
		for rows.Next() {
			var itemID uuid.UUID
			var name, base, category, grade, qty string
			var conv json.RawMessage
			// 7 columns selected, 7 Scan targets — keep in lockstep.
			if err := rows.Scan(&itemID, &name, &base, &category, &conv, &grade, &qty); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "stock load failed")
				return
			}
			it, ok := byItem[itemID]
			if !ok {
				if len(conv) == 0 {
					conv = json.RawMessage(`{}`)
				}
				it = &row{ItemID: itemID, NameEn: name, BaseUOM: base, Category: category,
					UOMConversions: conv, ByGrade: map[string]string{}, Total: "0"}
				byItem[itemID] = it
				order = append(order, itemID)
			}
			it.ByGrade[grade] = qty
			it.Total = dec.MustNew(it.Total).Add(dec.MustNew(qty)).String()
		}
		out := make([]row, 0, len(order))
		for _, id := range order {
			out = append(out, *byItem[id])
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"stock": out})
	}
}

// vsIndent is the live day view (FR-STK-07): requirement, stocked-in, graded
// usable, shortfall. Packed and dispatched join live from pck/dsp.
func vsIndent(d modules.Deps) http.HandlerFunc {
	type row struct {
		ItemID       uuid.UUID `json:"itemId"`
		NameEn       string    `json:"nameEn"`
		Requirement  string    `json:"requirement"`
		StockedIn    string    `json:"stockedIn"`
		GradedUsable string    `json:"gradedUsable"`
		// FR-PCK-03: graded stock already claimed by open work orders. Shown
		// beside the usable figure so the difference is explainable.
		Reserved   string `json:"reserved"`
		Packed     string `json:"packed"`
		Dispatched string `json:"dispatched"`
		Shortfall  string `json:"shortfall"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		date := r.URL.Query().Get("date")
		if date == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "date is required")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "view failed")
			return
		}
		defer tx.Rollback(r.Context())

		rows, err := tx.Query(r.Context(), `
			WITH req AS (
				SELECT pl.item_id, SUM(to_item_unit(pl.base_qty, pl.purchase_uom, itu.base_uom, itu.uom_conversions)) AS qty
				FROM po_lines pl
				JOIN pos p ON p.tenant_id = pl.tenant_id AND p.id = pl.po_id AND p.status = 'active'
				JOIN indents ind ON ind.tenant_id = pl.tenant_id AND ind.id = p.indent_id AND ind.status = 'active'
				JOIN items itu ON itu.tenant_id = pl.tenant_id AND itu.id = pl.item_id
				WHERE pl.tenant_id = current_tenant() AND ind.fulfilment_date = $1::date
				GROUP BY pl.item_id
			), stocked AS (
				SELECT item_id, SUM(qty) AS qty FROM stock_ins
				WHERE tenant_id = current_tenant() AND fulfilment_date = $1::date AND status = 'confirmed'
				GROUP BY item_id
			), graded AS (
				SELECT split_part(key, '/', 1)::uuid AS item_id, SUM(cached_balance) AS qty
				FROM ledger_accounts
				WHERE tenant_id = current_tenant() AND kind = 'stock_item' AND split_part(key, '/', 2) IN ('A', 'B')
				GROUP BY 1
			), reserved AS (
				-- Open allotments against graded stock, same rule as
				-- pck.ReservedFor: what an in-flight work order still expects to
				-- consume. Graded stock that is already spoken for is not
				-- available to allot again.
				SELECT l.item_id, SUM(GREATEST(l.target_qty - COALESCE(p.consumed, 0), 0)) AS qty
				FROM work_order_lines l
				LEFT JOIN (
					SELECT work_order_line_id, SUM(input_qty) AS consumed
					FROM packing_records WHERE tenant_id = current_tenant()
					GROUP BY work_order_line_id
				) p ON p.work_order_line_id = l.id
				WHERE l.tenant_id = current_tenant()
				  AND l.status IN ('assigned', 'in_progress')
				GROUP BY l.item_id
			), packed AS (
				SELECT l.item_id, SUM(pr.good_qty) AS qty
				FROM packing_records pr
				JOIN work_order_lines l ON l.tenant_id = pr.tenant_id AND l.id = pr.work_order_line_id
				JOIN work_orders w ON w.tenant_id = l.tenant_id AND w.id = l.work_order_id
				WHERE pr.tenant_id = current_tenant() AND w.fulfilment_date = $1::date
				GROUP BY l.item_id
			), dispatched AS (
				SELECT dl.item_id, SUM(dl.qty) AS qty
				FROM dispatch_lines dl
				JOIN dispatches ds ON ds.tenant_id = dl.tenant_id AND ds.id = dl.dispatch_id AND ds.status = 'confirmed'
				WHERE dl.tenant_id = current_tenant() AND ds.fulfilment_date = $1::date
				GROUP BY dl.item_id
			)
			SELECT req.item_id, i.name_en,
			       trim_scale(req.qty)::text,
			       trim_scale(COALESCE(stocked.qty, 0))::text,
			       -- What is actually free to allot: graded on hand minus what
			       -- open work orders have already claimed. The column has always
			       -- been called "graded usable" but showed the raw balance, so a
			       -- 40 kg allotment against 100 kg still read 100.
			       trim_scale(GREATEST(COALESCE(graded.qty, 0) - COALESCE(reserved.qty, 0), 0))::text,
			       trim_scale(COALESCE(reserved.qty, 0))::text,
			       -- Raw graded balance, kept for the shortfall arithmetic below:
			       -- stock reserved for today's work orders is still secured for
			       -- today, so netting it here would re-inflate the shortfall.
			       trim_scale(COALESCE(graded.qty, 0))::text,
			       trim_scale(COALESCE(packed.qty, 0))::text,
			       trim_scale(COALESCE(dispatched.qty, 0))::text
			FROM req
			JOIN items i ON i.tenant_id = current_tenant() AND i.id = req.item_id
			LEFT JOIN stocked ON stocked.item_id = req.item_id
			LEFT JOIN graded ON graded.item_id = req.item_id
			LEFT JOIN reserved ON reserved.item_id = req.item_id
			LEFT JOIN packed ON packed.item_id = req.item_id
			LEFT JOIN dispatched ON dispatched.item_id = req.item_id
			ORDER BY i.name_en`, date)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "view failed")
			return
		}
		defer rows.Close()
		out := []row{}
		for rows.Next() {
			var v row
			// 9 columns selected, 9 Scan targets — keep in lockstep.
			var gradedRaw string
			if err := rows.Scan(&v.ItemID, &v.NameEn, &v.Requirement, &v.StockedIn,
				&v.GradedUsable, &v.Reserved, &gradedRaw, &v.Packed, &v.Dispatched); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "view failed")
				return
			}
			// Shortfall is what the day's requirement still lacks, so everything
			// already secured counts: graded stock still on hand PLUS what has
			// been packed. Packing debits the A/B buckets it consumes, so
			// measuring against graded alone made the shortfall climb back toward
			// the full requirement as the day progressed — an item packed and
			// dispatched in full reported 100% short. Dispatched is not added:
			// it ships out of the packed pool and is already counted there.
			secured := dec.MustNew(gradedRaw).Add(dec.MustNew(v.Packed))
			short := dec.MustNew(v.Requirement).Sub(secured)
			if short.IsNegative() {
				short = dec.Zero
			}
			v.Shortfall = short.String()
			out = append(out, v)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"rows": out})
	}
}
