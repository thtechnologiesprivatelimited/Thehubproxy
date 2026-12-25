package pur

// Purchase ENTRY: the mandi flow (FR-PUR-07..13) plus the owner's
// pay-at-purchase extension — a payment step right after recording the
// purchase (full / partial / credit). Facts post when they happen: the cash
// payment posts to the khata at purchase time (a vendor advance until the
// stock-in credit lands per FR-VND-04/FR-STK-03); the FR-VND-05 balance
// formula nets them without special cases.

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/modules/pck"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/ledger"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

func registerEntries(reg *httpapi.Registrar, d modules.Deps) {
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/purchases", Module: rbac.PUR, Need: rbac.Write, Handler: createPurchase(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/purchases", Module: rbac.PUR, Need: rbac.Read, Handler: listPurchases(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPatch, Pattern: "/purchases/{purchaseID}", Module: rbac.PUR, Need: rbac.Write, Handler: editPurchase(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/purchases/{purchaseID}/void", Module: rbac.PUR, Need: rbac.Write, Handler: voidPurchase(d)})
	// Post-stock-in correction is Admin-only: PUR=Full. A Supervisor-level
	// role (PUR=Write) gets 403 (FR-USR-04, FR-PUR-11).
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/purchases/{purchaseID}/admin-correct", Module: rbac.PUR, Need: rbac.Full, Handler: adminCorrectPurchase(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/purchase-lines/{lineID}/finalize-rate", Module: rbac.PUR, Need: rbac.Write, Handler: finalizeRate(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/purchases/progress", Module: rbac.PUR, Need: rbac.Read, Handler: progress(d)})
}

type lineInput struct {
	ItemID uuid.UUID `json:"itemId"`
	// Set instead of itemId when the buyer bought a product that covers several
	// SKUs — ten kilos of baby potato, not six of the 300 gm pack and four of
	// the 500 gm. The server splits it across the members before anything is
	// written, so every table downstream still sees ordinary per-item lines.
	BuyGroup    string `json:"buyGroup,omitempty"`
	Qty         string `json:"qty"`
	UOM         string `json:"uom"`
	Rate        string `json:"rate"`
	RateStatus  string `json:"rateStatus"` // provisional | final (default)
	CratesTaken int    `json:"cratesTaken"`
	// Confirmed acknowledges a plausibility deviation (FR-PUR-13): without it
	// an out-of-band entry is rejected with the deviations listed.
	Confirmed bool `json:"confirmed"`
}

type paymentInput struct {
	Kind      string `json:"kind"` // full | partial
	Amount    string `json:"amount,omitempty"`
	Mode      string `json:"mode"`
	Reference string `json:"reference"`
}

func createPurchase(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			VendorID       uuid.UUID     `json:"vendorId"`
			FulfilmentDate string        `json:"fulfilmentDate"`
			Notes          string        `json:"notes"`
			Lines          []lineInput   `json:"lines"`
			Payment        *paymentInput `json:"payment"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.VendorID == uuid.Nil || len(req.Lines) == 0 {
			httpapi.WriteError(w, http.StatusBadRequest, "vendorId and lines are required")
			return
		}
		if _, err := time.Parse("2006-01-02", req.FulfilmentDate); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "fulfilmentDate must be yyyy-mm-dd")
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "purchase failed")
			return
		}
		defer tx.Rollback(ctx)

		// Expand any line bought as a product group into one line per SKU.
		//
		// Done here, before validation and before a single row is written, so
		// that rate bands, deviation checks, stock postings and the buying list
		// all go on seeing plain per-item lines. The group is a way of asking
		// the question on the phone, not a new kind of purchase.
		if lines, err := expandBuyGroups(ctx, tx, req.Lines, req.FulfilmentDate); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, err.Error())
			return
		} else {
			req.Lines = lines
		}

		// Plausibility pass over all lines first (FR-PUR-13): every deviation
		// must be explicitly confirmed or the whole entry is rejected.
		type parsedLine struct {
			in        lineInput
			qty, rate dec.D
			amount    dec.D
			deviation []string
			// The item's own unit, which is what an unstated purchase unit
			// means. Hardcoding "kg" was safe only while every item was
			// weighed: for a count-based item it stored a unit the line was
			// not bought in, and the buy list would never see the purchase
			// because progress matches a purchase to a plan line BY UNIT.
			itemBaseUOM string
			// What the buyer actually bought, before conversion — "3 tray", not
			// "60 piece". Set only when a conversion changed the figures, so a
			// plain kg buy leaves these empty. Display only: qty/storedUOM stay
			// authoritative for stock, because a container count cannot be split.
			enteredQty *dec.D
			enteredUOM string
			// The unit the STORED quantity is in, after any conversion.
			storedUOM string
		}
		var parsed []parsedLine
		var unconfirmed []map[string]any
		total := dec.Zero
		totalCrates := 0
		for i, l := range req.Lines {
			qty, err1 := dec.New(l.Qty)
			rate, err2 := dec.New(l.Rate)
			if err1 != nil || err2 != nil || !qty.IsPositive() || !rate.IsPositive() || l.CratesTaken < 0 {
				httpapi.WriteError(w, http.StatusBadRequest, "qty and rate must be positive numbers on every line")
				return
			}
			var bandMin, bandMax, maxQty, crateKg *dec.D
			var itemBaseUOM string
			var conversions []byte
			if err := tx.QueryRow(ctx, `
				SELECT rate_band_min, rate_band_max, max_entry_qty, crate_kg, base_uom, uom_conversions
				FROM items WHERE tenant_id = current_tenant() AND id = $1 AND status = 'active'`,
				l.ItemID).Scan(&bandMin, &bandMax, &maxQty, &crateKg, &itemBaseUOM, &conversions); err != nil {
				httpapi.WriteError(w, http.StatusBadRequest, "unknown item on a line")
				return
			}

			// Request #3: produce bought by the crate is counted in crates at
			// the mandi, so let the buyer enter crates and convert here rather
			// than making him do the multiplication. The rate stays per base
			// unit — that is what the vendor quotes and what the bands police —
			// so only the quantity converts.
			//
			// Crates entered this way are also crates owed: a buyer who typed
			// the crate count into the quantity field and left cratesTaken at
			// zero would walk away with the vendor's crates and no record of
			// it, which is precisely what the crate ledger exists to prevent.
			// The unit the stored quantity ends up in. A unit the item knows a
			// conversion for is converted to the item's own unit and LABELLED
			// with it, because that is the unit the number is now in. Crate
			// always did the conversion and then kept the word "crate" on the
			// row, which read as 3 crates while holding 60 kg — and once a
			// purchase is matched to a buy line BY UNIT, that mislabel means a
			// crate purchase credits nothing at all.
			//
			// A unit with no conversion is kept exactly as entered. That is how
			// a count-ordered buy line is satisfied (ADR 0007 rev 2): the item's
			// conversion map is denominated in its base unit and cannot say what
			// a piece weighs, so converting would be inventing a number.
			storedUOM := l.UOM
			var enteredQty *dec.D
			var enteredUOM string
			if strings.EqualFold(l.UOM, "crate") {
				if crateKg == nil || !crateKg.IsPositive() {
					httpapi.WriteError(w, http.StatusBadRequest,
						"this item has no crate weight set, so it cannot be bought by the crate — set kg per crate on the item first")
					return
				}
				crates := qty
				qty = dec.Qty(crates.Mul(*crateKg))
				storedUOM = itemBaseUOM
				if l.CratesTaken == 0 {
					l.CratesTaken = int(crates.IntPart())
					req.Lines[i].CratesTaken = l.CratesTaken
				}
			} else if l.UOM != "" && !strings.EqualFold(l.UOM, itemBaseUOM) {
				// The vendor's terms, not the buy list's. A purchase list asking
				// for 40 kg of onion is satisfied by a sack, a bag or a dozen,
				// and the buyer should record what they actually bought rather
				// than doing arithmetic in their head at the mandi.
				if factor, ok := unitFactor(conversions, l.UOM); ok {
					// Keep what was bought before the figures are rewritten —
					// this is the only description that matches the lorry, and
					// the gate needs it to count trays rather than avocados.
					asEntered := dec.Qty(qty)
					enteredQty, enteredUOM = &asEntered, l.UOM
					qty = dec.Qty(qty.Mul(factor))
					storedUOM = itemBaseUOM
				}
				// No conversion: kept as entered. Either it is the unit the buy
				// line itself is counted in — which is correct and needs no
				// conversion — or it is a unit nobody has configured, and the
				// check below refuses it rather than guessing a weight.
			}

			// A unit that is neither the item's own, nor convertible to it, nor
			// the unit a buy line for this item is counted in, is a unit this
			// purchase cannot be reconciled against anything in. Refusing names
			// what is missing; accepting it would file a quantity that no
			// screen could ever add up.
			if storedUOM != "" && !strings.EqualFold(storedUOM, itemBaseUOM) {
				var isBuyUnit bool
				if err := tx.QueryRow(ctx, `
					SELECT EXISTS (
						SELECT 1 FROM purchase_plan_lines
						WHERE tenant_id = current_tenant() AND fulfilment_date = $1::date
						  AND item_id = $2 AND lower(purchase_uom) = lower($3))`,
					req.FulfilmentDate, l.ItemID, storedUOM).Scan(&isBuyUnit); err != nil {
					httpapi.WriteError(w, http.StatusInternalServerError, "purchase failed")
					return
				}
				if !isBuyUnit {
					httpapi.WriteError(w, http.StatusBadRequest,
						"this item has no conversion for \""+l.UOM+"\", and nothing on today's buying list is counted in it — "+
							"add a conversion on the item first, or record the purchase in "+itemBaseUOM)
					return
				}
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
			// The bands are stored per BASE unit. When the line could not be
			// converted — a count-ordered buy line denominated in a unit the
			// item cannot weigh — qty and rate are still in THAT unit, and
			// comparing them to per-kg bounds flags plausible entries as
			// deviations. A false alarm the buyer must dismiss at every entry
			// teaches them to dismiss the real ones too, so the check is
			// dropped rather than applied to a number it does not describe.
			var deviations []string
			if bandMin != nil && rate.LessThan(*bandMin) {
				deviations = append(deviations, "rate "+rate.String()+" is below the plausible band (min "+bandMin.String()+")")
			}
			if bandMax != nil && rate.GreaterThan(*bandMax) {
				deviations = append(deviations, "rate "+rate.String()+" is above the plausible band (max "+bandMax.String()+")")
			}
			if maxQty != nil && qty.GreaterThan(*maxQty) {
				deviations = append(deviations, "qty "+qty.String()+" exceeds the single-entry maximum "+maxQty.String())
			}
			if len(deviations) > 0 && !l.Confirmed {
				// "line" is 1-based to match the mobile contract (contracts.ts) and
				// markConfirmedLines, which acknowledges flagged lines by 1-based index.
				// Sending 0-based here meant the confirm never matched, so a flagged
				// entry could never be saved (the "Confirm and save" loop).
				unconfirmed = append(unconfirmed, map[string]any{"line": i + 1, "deviations": deviations})
			}
			amount := dec.Money(qty.Mul(rate))
			total = total.Add(amount)
			totalCrates += l.CratesTaken
			parsed = append(parsed, parsedLine{in: l, qty: dec.Qty(qty), rate: dec.Money(rate),
				amount: amount, deviation: deviations, itemBaseUOM: itemBaseUOM, storedUOM: storedUOM,
				enteredQty: enteredQty, enteredUOM: enteredUOM})
		}
		if len(unconfirmed) > 0 {
			httpapi.WriteJSON(w, http.StatusUnprocessableEntity, map[string]any{
				"error":                "entry outside plausible ranges; confirm each flagged line to proceed",
				"requiresConfirmation": true,
				"lines":                unconfirmed,
			})
			return
		}

		// Payment resolution (pay-at-purchase).
		paymentStatus := "credit"
		payAmount := dec.Zero
		if req.Payment != nil {
			switch req.Payment.Kind {
			case "full":
				paymentStatus, payAmount = "paid_full", total
			case "partial":
				amt, err := dec.New(req.Payment.Amount)
				if err != nil || !amt.IsPositive() {
					httpapi.WriteError(w, http.StatusBadRequest, "partial payment needs a positive amount")
					return
				}
				payAmount = dec.Money(amt)
				if payAmount.GreaterThan(total) {
					httpapi.WriteError(w, http.StatusBadRequest, "payment exceeds the purchase amount; overpayments are Admin adjustments")
					return
				}
				paymentStatus = "paid_partial"
				if payAmount.Equal(total) {
					paymentStatus = "paid_full"
				}
			default:
				httpapi.WriteError(w, http.StatusBadRequest, "payment.kind must be full or partial")
				return
			}
			switch req.Payment.Mode {
			case "cash", "upi", "bank":
			default:
				httpapi.WriteError(w, http.StatusBadRequest, "payment.mode must be cash, upi, or bank")
				return
			}
		}

		purchaseID := uuid.New()
		if _, err := tx.Exec(ctx, `
			INSERT INTO purchases (tenant_id, id, vendor_id, fulfilment_date, payment_status, notes, created_by)
			VALUES (current_tenant(), $1, $2, $3::date, $4, $5, $6)`,
			purchaseID, req.VendorID, req.FulfilmentDate, paymentStatus, req.Notes, caller.UserID); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "purchase failed; check vendor")
			return
		}
		lineIDs := make([]uuid.UUID, 0, len(parsed))
		for _, l := range parsed {
			rateStatus := "final"
			if l.in.RateStatus == "provisional" {
				rateStatus = "provisional"
			}
			var devJSON any
			if len(l.deviation) > 0 {
				devJSON, _ = json.Marshal(map[string]any{"deviations": l.deviation, "confirmedBy": caller.UserID})
			}
			id := uuid.New()
			lineIDs = append(lineIDs, id)
			// planned = the item was on the day's buying list; link back to that
			// plan line so an on-list buy is traceable and an off-list buy is
			// flagged unplanned (FR-PUR-08).
			var planLineID *uuid.UUID
			var plID uuid.UUID
			if e := tx.QueryRow(ctx, `
				SELECT id FROM purchase_plan_lines
				WHERE tenant_id = current_tenant() AND fulfilment_date = $1::date AND item_id = $2`,
				req.FulfilmentDate, l.in.ItemID).Scan(&plID); e == nil {
				planLineID = &plID
			}
			if _, err := tx.Exec(ctx, `
				INSERT INTO purchase_lines (tenant_id, id, purchase_id, item_id, qty, uom, rate, rate_status, amount, crates_taken, planned, plan_line_id, deviation, entered_qty, entered_uom)
				VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
				id, purchaseID, l.in.ItemID, l.qty, orItemUnit(l.storedUOM, l.itemBaseUOM), l.rate, rateStatus, l.amount, l.in.CratesTaken, planLineID != nil, planLineID, devJSON,
				l.enteredQty, nilIfEmpty(l.enteredUOM)); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "purchase failed")
				return
			}
		}

		// Remember what this vendor sells.
		//
		// The buying screen already filters the item picker to a vendor's own
		// items, and falls back to the whole catalogue when a vendor has none —
		// which is every vendor, because nothing ever wrote to item_vendors.
		// Asking someone to map 158 items across 18 traders by hand was never
		// going to happen; buying from them is the honest signal, and it costs
		// the buyer nothing.
		//
		// On SAVE, not on pick: opening an item and backing out is not a
		// purchase, and a vendor should not acquire a product because somebody
		// looked at it.
		//
		// ON CONFLICT DO NOTHING so an existing mapping — and its is_preferred
		// flag, set deliberately in the admin — is never overwritten by a
		// routine purchase.
		for _, l := range parsed {
			if _, err := tx.Exec(ctx, `
				INSERT INTO item_vendors (tenant_id, item_id, vendor_id)
				VALUES (current_tenant(), $1, $2)
				ON CONFLICT DO NOTHING`, l.in.ItemID, req.VendorID); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "purchase failed")
				return
			}
		}

		// Crates taken post to the vendor-side ledger at save time (FR-PUR-10).
		if totalCrates > 0 {
			if err := ledger.Post(ctx, tx, ledger.Posting{
				Account: ledger.Account{Kind: ledger.CrateVendor, Key: req.VendorID.String() + "/crate"},
				Delta:   dec.FromInt(int64(totalCrates)),
				RefType: "purchase", RefID: purchaseID.String(), CreatedBy: caller.UserID,
			}); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "purchase failed")
				return
			}
		}

		// Pay-at-purchase: payment row + khata entry, atomic with the purchase.
		if req.Payment != nil {
			paymentID := uuid.New()
			if _, err := tx.Exec(ctx, `
				INSERT INTO vendor_payments (tenant_id, id, vendor_id, purchase_id, amount, mode, reference, note, recorded_by)
				VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, 'paid at purchase', $7)`,
				paymentID, req.VendorID, purchaseID, payAmount, req.Payment.Mode, req.Payment.Reference, caller.UserID); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "purchase failed")
				return
			}
			if err := ledger.Post(ctx, tx, ledger.Posting{
				Account: ledger.Account{Kind: ledger.VendorKhata, Key: req.VendorID.String()},
				Delta:   payAmount.Neg(),
				RefType: "vendor_payment", RefID: paymentID.String(),
				Meta:      map[string]any{"mode": req.Payment.Mode, "reference": req.Payment.Reference, "atPurchase": true},
				CreatedBy: caller.UserID,
			}); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "purchase failed")
				return
			}
		}

		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "purchase failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{
			"id": purchaseID, "lineIds": lineIDs,
			"total": total.String(), "paymentStatus": paymentStatus,
		})
	}
}

func listPurchases(d modules.Deps) http.HandlerFunc {
	type line struct {
		ID          uuid.UUID       `json:"id"`
		ItemID      uuid.UUID       `json:"itemId"`
		NameEn      string          `json:"nameEn"`
		Qty         string          `json:"qty"`
		UOM         string          `json:"uom"`
		Rate        string          `json:"rate"`
		RateStatus  string          `json:"rateStatus"`
		Amount      string          `json:"amount"`
		CratesTaken int             `json:"cratesTaken"`
		StockInID   *uuid.UUID      `json:"stockInId"`
		Deviation   json.RawMessage `json:"deviation"`
		// FR-PUR-08: false means the buyer bought something the purchase list did
		// not plan for; a planned line carries the plan line it fulfils.
		Planned    bool       `json:"planned"`
		PlanLineID *uuid.UUID `json:"planLineId"`
	}
	type purchase struct {
		ID            uuid.UUID `json:"id"`
		VendorID      uuid.UUID `json:"vendorId"`
		VendorName    string    `json:"vendorName"`
		Datetime      time.Time `json:"datetime"`
		PaymentStatus string    `json:"paymentStatus"`
		Status        string    `json:"status"`
		Lines         []line    `json:"lines"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		date := r.URL.Query().Get("date")
		if date == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "date is required")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "purchase list failed")
			return
		}
		defer tx.Rollback(r.Context())

		rows, err := tx.Query(r.Context(), `
			SELECT p.id, p.vendor_id, v.name, p.purchase_datetime, p.payment_status, p.status,
			       l.id, l.item_id, i.name_en, trim_scale(l.qty)::text, l.uom, trim_scale(l.rate)::text,
			       l.rate_status, trim_scale(l.amount)::text, l.crates_taken, l.stock_in_id, l.deviation,
			       l.planned, l.plan_line_id
			FROM purchases p
			JOIN vendors v ON v.tenant_id = p.tenant_id AND v.id = p.vendor_id
			JOIN purchase_lines l ON l.tenant_id = p.tenant_id AND l.purchase_id = p.id
			JOIN items i ON i.tenant_id = p.tenant_id AND i.id = l.item_id
			WHERE p.tenant_id = current_tenant() AND p.fulfilment_date = $1::date
			ORDER BY p.purchase_datetime, p.id`, date)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "purchase list failed")
			return
		}
		defer rows.Close()
		byID := map[uuid.UUID]*purchase{}
		var order []uuid.UUID
		for rows.Next() {
			var p purchase
			var l line
			// 19 columns selected, 19 Scan targets — keep these in lockstep.
			if err := rows.Scan(&p.ID, &p.VendorID, &p.VendorName, &p.Datetime, &p.PaymentStatus, &p.Status,
				&l.ID, &l.ItemID, &l.NameEn, &l.Qty, &l.UOM, &l.Rate, &l.RateStatus, &l.Amount,
				&l.CratesTaken, &l.StockInID, &l.Deviation, &l.Planned, &l.PlanLineID); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "purchase list failed")
				return
			}
			existing, ok := byID[p.ID]
			if !ok {
				p.Lines = []line{}
				byID[p.ID] = &p
				order = append(order, p.ID)
				existing = &p
			}
			existing.Lines = append(existing.Lines, l)
		}
		out := make([]purchase, 0, len(order))
		for _, id := range order {
			out = append(out, *byID[id])
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"purchases": out})
	}
}

// voidPurchase reverses a pre-stock-in entry (FR-PUR-11). Crates are
// reversed; an at-purchase payment stays on the khata as an unapplied advance
// for Admin to resolve (reassign or cash-back adjustment).
func voidPurchase(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		purchaseID, err := uuid.Parse(chi.URLParam(r, "purchaseID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid purchase id")
			return
		}
		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "void failed")
			return
		}
		defer tx.Rollback(ctx)

		var vendorID uuid.UUID
		var status string
		if err := tx.QueryRow(ctx, `
			SELECT vendor_id, status FROM purchases
			WHERE tenant_id = current_tenant() AND id = $1`, purchaseID).Scan(&vendorID, &status); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "purchase not found")
			return
		}
		if status != "active" {
			httpapi.WriteError(w, http.StatusConflict, "purchase is already voided")
			return
		}
		var stockedIn bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (SELECT 1 FROM purchase_lines
			WHERE tenant_id = current_tenant() AND purchase_id = $1 AND stock_in_id IS NOT NULL)`,
			purchaseID).Scan(&stockedIn); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "void failed")
			return
		}
		if stockedIn {
			httpapi.WriteError(w, http.StatusConflict, "stock-in is confirmed against this purchase; only an audit-logged Admin correction can change it")
			return
		}

		var crates int
		if err := tx.QueryRow(ctx, `
			SELECT COALESCE(SUM(crates_taken), 0) FROM purchase_lines
			WHERE tenant_id = current_tenant() AND purchase_id = $1`, purchaseID).Scan(&crates); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "void failed")
			return
		}
		if crates > 0 {
			if err := ledger.Post(ctx, tx, ledger.Posting{
				Account: ledger.Account{Kind: ledger.CrateVendor, Key: vendorID.String() + "/crate"},
				Delta:   dec.FromInt(int64(crates)).Neg(),
				RefType: "purchase_void", RefID: purchaseID.String(), CreatedBy: caller.UserID,
			}); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "void failed")
				return
			}
		}
		if _, err := tx.Exec(ctx, `
			UPDATE purchases SET status = 'voided' WHERE tenant_id = current_tenant() AND id = $1`,
			purchaseID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "void failed")
			return
		}
		if err := audit.Record(ctx, tx, caller.UserID, "purchase.voided", "purchase", purchaseID.String(), nil, nil); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "void failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "void failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}

// finalizeRate updates a provisional mandi rate (FR-PUR-12): audit-logged,
// same-day-or-next-day window, khata difference posted as a linked
// rate-correction when the stock-in has already been confirmed, and the
// stock-in revalued for FR-STK-10.
func finalizeRate(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		lineID, err := uuid.Parse(chi.URLParam(r, "lineID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid line id")
			return
		}
		var req struct {
			Rate string `json:"rate"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "rate is required")
			return
		}
		newRate, err := dec.New(req.Rate)
		if err != nil || !newRate.IsPositive() {
			httpapi.WriteError(w, http.StatusBadRequest, "rate must be a positive number")
			return
		}
		newRate = dec.Money(newRate)

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "finalization failed")
			return
		}
		defer tx.Rollback(ctx)

		var purchaseID, vendorID uuid.UUID
		var stockInID *uuid.UUID
		var qty, oldRate dec.D
		var rateStatus string
		var purchasedAt time.Time
		if err := tx.QueryRow(ctx, `
			SELECT l.purchase_id, p.vendor_id, l.stock_in_id, l.qty, l.rate, l.rate_status, p.purchase_datetime
			FROM purchase_lines l
			JOIN purchases p ON p.tenant_id = l.tenant_id AND p.id = l.purchase_id
			WHERE l.tenant_id = current_tenant() AND l.id = $1`,
			lineID).Scan(&purchaseID, &vendorID, &stockInID, &qty, &oldRate, &rateStatus, &purchasedAt); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "purchase line not found")
			return
		}
		if rateStatus != "provisional" {
			httpapi.WriteError(w, http.StatusConflict, "rate is already final")
			return
		}
		// Same day or next day only (FR-PUR-12).
		if time.Now().After(purchasedAt.AddDate(0, 0, 2).Truncate(24 * time.Hour)) {
			httpapi.WriteError(w, http.StatusConflict, "finalization window (same or next day) has passed")
			return
		}

		newAmount := dec.Money(qty.Mul(newRate))
		if _, err := tx.Exec(ctx, `
			UPDATE purchase_lines SET rate = $2, amount = $3, rate_status = 'final'
			WHERE tenant_id = current_tenant() AND id = $1`, lineID, newRate, newAmount); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "finalization failed")
			return
		}

		// Khata difference posts only if the credit already exists (stock-in
		// confirmed); otherwise the eventual stock-in credit uses the new rate.
		diff := dec.Money(qty.Mul(newRate.Sub(oldRate)))
		if stockInID != nil {
			if _, err := tx.Exec(ctx, `
				UPDATE stock_ins SET rate = $2 WHERE tenant_id = current_tenant() AND id = $1 `,
				*stockInID, newRate); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "finalization failed")
				return
			}
			if !diff.IsZero() {
				if err := ledger.Post(ctx, tx, ledger.Posting{
					Account: ledger.Account{Kind: ledger.VendorKhata, Key: vendorID.String()},
					Delta:   diff,
					RefType: "rate_correction", RefID: lineID.String(),
					Meta:      map[string]any{"oldRate": oldRate.String(), "newRate": newRate.String()},
					CreatedBy: caller.UserID,
				}); err != nil {
					httpapi.WriteError(w, http.StatusInternalServerError, "finalization failed")
					return
				}
			}
		}
		if err := audit.Record(ctx, tx, caller.UserID, "purchase.rate_finalized", "purchase_line", lineID.String(),
			map[string]any{"rate": oldRate.String()},
			map[string]any{"rate": newRate.String(), "khataDiff": diff.String()}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "finalization failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "finalization failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"rate": newRate.String(), "khataDiff": diff.String()})
	}
}

// progress is the live mandi view (FR-PUR-09): required vs bought vs
// remaining per item. Provisional and final rates count identically for
// quantity (FR-PUR-12).
// progressRow is one line of the buying list.
type progressRow struct {
	ItemID uuid.UUID `json:"itemId"`
	NameEn string    `json:"nameEn"`
	NameHi string    `json:"nameHi"`
	// The unit these figures are in. Items are not all kg — a marketplace
	// SKU is ordered as a count of packs — so the caller must never assume.
	BaseUom   string `json:"baseUom"`
	Required  string `json:"required"`
	Purchased string `json:"purchased"`
	Remaining string `json:"remaining"`
	// Loose stock already in the building (graded A/B + ungraded), so the
	// buyer can see what they hold before buying more. Packed stock (P) is
	// excluded: it is already committed to an order, not free to cover new
	// demand.
	OnHand string `json:"onHand"`
	// The unit OnHand is in — the ITEM's own, which is not always the unit
	// this line is bought in. Stock is held per item, not per buy line, so
	// a row asking for 20 pieces can be sitting on 40 kg. Labelling that 40
	// with the line's unit would read "40 piece", which is exactly the
	// class of lie the per-unit work exists to remove.
	OnHandUom string `json:"onHandUom"`
	// What the stores actually ordered for the day, BEFORE the buffer and
	// before stock on hand was netted off.
	//
	// `Required` is the system's suggestion and already has the deduction
	// applied. Showing only that, above an "in stock" line, invited the
	// buyer to subtract the same stock a second time — the screen looked
	// like it was helping and was setting up a double deduction. The buyer
	// needs the demand and the suggestion as two separate numbers.
	Ordered string `json:"ordered"`
	// The item's category, so the buying screen can be filtered down to the
	// part of the mandi the buyer is standing in. A 130-row list read
	// top-to-bottom is a lot of scrolling past leaves to reach the fruit.
	Category string `json:"category"`
	// Set when this row is several SKUs bought as one line — "Baby Potato",
	// covering the 300 gm and 500 gm packs. The figures above are then the
	// sum across its members, and a purchase is recorded against the group
	// rather than against any one SKU.
	BuyGroup string `json:"buyGroup,omitempty"`
	// How many items this row stands for. 0 when it is a plain item, so the
	// screen can say "covers 2 SKUs" only where that is true.
	MemberCount int `json:"memberCount,omitempty"`
}

// mergeBuyGroups collapses the SKUs of one product into a single line to buy.
//
// "Baby Potato 300 gm" and "Baby Potato 500 gm" are one sack at the mandi. Left
// separate, a buyer stands in front of that sack and works through two errands
// while the day's real requirement for the produce is never on screen as one
// number.
//
// Grouping is per UNIT, not per product. The existing rule that a product's
// units stay apart is not relaxed here: three pieces plus two kilos is five of
// nothing, and a group whose members disagreed about the unit would put exactly
// that meaningless total in front of a buyer. Members of a group share a base
// unit in practice, so this almost always yields one line — and where it does
// not, the units stay visibly separate instead of being silently added.
//
// Ungrouped items pass through untouched, which is every item until somebody
// declares otherwise in the admin.
func mergeBuyGroups(rows []progressRow) []progressRow {
	out := make([]progressRow, 0, len(rows))
	at := map[string]int{} // group|unit -> index in out
	for _, r := range rows {
		if r.BuyGroup == "" {
			out = append(out, r)
			continue
		}
		key := r.BuyGroup + "|" + strings.ToLower(r.BaseUom)
		i, seen := at[key]
		if !seen {
			// The group's own name leads: a line labelled "Baby Potato 300 gm"
			// that actually covers both packs would be a lie about what to buy.
			r.NameEn = r.BuyGroup
			r.NameHi = r.BuyGroup
			r.MemberCount = 1
			at[key] = len(out)
			out = append(out, r)
			continue
		}
		g := &out[i]
		g.MemberCount++
		g.Required = addDec(g.Required, r.Required)
		g.Ordered = addDec(g.Ordered, r.Ordered)
		g.Purchased = addDec(g.Purchased, r.Purchased)
		// On-hand is summed only when the members agree on the unit it is held
		// in. They normally do; when they do not, adding it would relabel one
		// unit as another — the exact failure the per-unit work exists to stop.
		if strings.EqualFold(g.OnHandUom, r.OnHandUom) {
			g.OnHand = addDec(g.OnHand, r.OnHand)
		}
	}
	return out
}

// addDec sums two decimal strings, treating an unparseable one as zero rather
// than panicking a whole buying list over one bad row.
func addDec(a, b string) string {
	x, err1 := dec.New(a)
	y, err2 := dec.New(b)
	if err1 != nil || err2 != nil {
		return a
	}
	return x.Add(y).String()
}

func progress(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		date := r.URL.Query().Get("date")
		if date == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "date is required")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "progress failed")
			return
		}
		defer tx.Rollback(r.Context())

		// Until somebody releases the day, the buyers see nothing. The plan is
		// built the moment an indent lands (FR-PUR-01) so nobody has to press
		// "generate" before buying can start — but on a day with codes still in
		// quarantine that plan is real, plausible and SHORT, and a buyer who
		// opened it early had nothing on screen to tell them so.
		var released bool
		if err := tx.QueryRow(r.Context(), `
			SELECT EXISTS (SELECT 1 FROM purchase_plan_releases
			               WHERE tenant_id = current_tenant() AND fulfilment_date = $1::date)`,
			date).Scan(&released); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "progress failed")
			return
		}
		if !released {
			httpapi.WriteJSON(w, http.StatusOK, map[string]any{
				"progress": []progressRow{}, "released": false,
			})
			return
		}

		rows, err := tx.Query(r.Context(), `
			SELECT l.item_id, i.name_en, i.name_hi, i.category, i.buy_group,
			       -- The unit the LINE buys in, not the item's own. One item can
			       -- produce a kg line and a piece line (ADR 0007 rev 2), and
			       -- labelling both with base_uom is how an order counted in
			       -- pieces reached the buyer's phone as a weight.
			       COALESCE(NULLIF(l.purchase_uom, ''), i.base_uom) AS buy_uom,
			       trim_scale(COALESCE(l.adjusted_qty, l.computed_qty))::text AS required,
			       COALESCE(l.inputs ->> 'poQty', '0') AS ordered,
			       trim_scale(COALESCE(bought.total, 0))::text AS purchased,
			       trim_scale(COALESCE((
			           SELECT SUM(la.cached_balance) FROM ledger_accounts la
			           WHERE la.tenant_id = l.tenant_id AND la.kind = 'stock_item'
			             AND la.key IN (l.item_id::text || '/A', l.item_id::text || '/B', l.item_id::text || '/U')
			       ), 0))::text AS on_hand,
			       i.base_uom AS on_hand_uom
			FROM purchase_plan_lines l
			JOIN items i ON i.tenant_id = l.tenant_id AND i.id = l.item_id
			LEFT JOIN (
				-- Per unit as well as per item: joining on the item alone credits
				-- a purchase of 20 pieces against the kg line too, so both lines
				-- read as bought and the buyer stops early.
				SELECT pl.item_id, pl.uom, SUM(pl.qty) AS total
				FROM purchase_lines pl
				JOIN purchases p ON p.tenant_id = pl.tenant_id AND p.id = pl.purchase_id
				WHERE pl.tenant_id = current_tenant() AND p.fulfilment_date = $1::date AND p.status = 'active'
				GROUP BY pl.item_id, pl.uom
			) bought ON bought.item_id = l.item_id
			         AND bought.uom = COALESCE(NULLIF(l.purchase_uom, ''), i.base_uom)
			WHERE l.tenant_id = current_tenant() AND l.fulfilment_date = $1::date
			ORDER BY i.name_en, buy_uom`, date)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "progress failed")
			return
		}
		defer rows.Close()
		out := []progressRow{}
		for rows.Next() {
			var p progressRow
			// 11 columns selected, 11 Scan targets — keep in lockstep.
			// `category` follows name_hi, `buy_group` follows category, and
			// `ordered` sits immediately after `required` in the SELECT.
			if err := rows.Scan(&p.ItemID, &p.NameEn, &p.NameHi, &p.Category, &p.BuyGroup,
				&p.BaseUom, &p.Required, &p.Ordered, &p.Purchased, &p.OnHand, &p.OnHandUom); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "progress failed")
				return
			}
			out = append(out, p)
		}
		out = mergeBuyGroups(out)
		for i := range out {
			req := dec.MustNew(out[i].Required)
			got := dec.MustNew(out[i].Purchased)
			rem := req.Sub(got)
			if rem.IsNegative() {
				rem = dec.Zero
			}
			out[i].Remaining = rem.String()
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"progress": out, "released": true})
	}
}

// orItemUnit resolves the unit a purchase line was bought in. An unstated unit
// means the item's own — not literally kilograms, which is only the same thing
// for produce that is weighed.
// nilIfEmpty keeps an unset unit as SQL NULL rather than an empty string, so
// "nothing was converted" and "converted into ”" stay distinguishable.
func nilIfEmpty(s string) any {
	if s == "" {
		return nil
	}
	return s
}

func orItemUnit(uom, itemBaseUOM string) string {
	if uom != "" {
		return uom
	}
	if itemBaseUOM != "" {
		return itemBaseUOM
	}
	return "kg"
}

// usableGradedStock is the FR-STK-08 definition: current graded stock (A + B)
// minus quantities reserved by open work orders (FR-PCK-03).
func usableGradedStock(ctx context.Context, tx pgx.Tx, itemID uuid.UUID) (dec.D, error) {
	var total dec.D
	if err := tx.QueryRow(ctx, `
		SELECT COALESCE(SUM(cached_balance), 0) FROM ledger_accounts
		WHERE tenant_id = current_tenant() AND kind = 'stock_item'
		  AND key IN ($1, $2)`,
		itemID.String()+"/A", itemID.String()+"/B").Scan(&total); err != nil {
		return dec.Zero, err
	}
	for _, grade := range []string{"A", "B"} {
		reserved, err := pck.ReservedFor(ctx, tx, itemID, grade)
		if err != nil {
			return dec.Zero, err
		}
		total = total.Sub(reserved)
	}
	if total.IsNegative() {
		total = dec.Zero
	}
	return total, nil
}

// unitFactor reads how much of the item's base unit one of `uom` is, from the
// item's own conversion map (FR-ITM-03). Case-insensitive, because a buyer
// picking "Box" and a config saying "box" mean the same thing.
func unitFactor(conversions []byte, uom string) (dec.D, bool) {
	if len(conversions) == 0 {
		return dec.Zero, false
	}
	var m map[string]json.Number
	if err := json.Unmarshal(conversions, &m); err != nil {
		return dec.Zero, false
	}
	for k, v := range m {
		if !strings.EqualFold(k, uom) {
			continue
		}
		f, err := dec.New(v.String())
		if err != nil || !f.IsPositive() {
			return dec.Zero, false
		}
		return f, true
	}
	return dec.Zero, false
}
