package stk

// The Gate Pass: receiving a delivery in one act.
//
// Receiving took three steps — key a draft against a purchase line, count it at
// the gate, confirm it into stock. The draft was the redundant one: the
// purchase line already said what was coming, so a person was re-typing a
// prediction the system had already made, and the gatekeeper's real work
// (counting what turned up) was the second half of somebody else's document.
//
// Here the gatekeeper works a list of purchase lines not yet received and
// records, per line: what actually arrived, how much of it was unusable, the
// crates, photographs, and a note. The receipt is written as a consequence.
//
// Four rules, each of which could have gone the other way:
//
//   - GOOD STOCK ENTERS IMMEDIATELY. received − damaged goes into inventory as
//     the count is taken. The produce is on the floor and the packing plan
//     needs to see it; holding it behind an Admin decision stalls the morning
//     on somebody who is asleep. What waits for the Admin is the money.
//
//   - A DISCREPANCY NEVER BLOCKS THE NEXT LINE. It raises a ticket and the
//     gatekeeper carries on. A gate that stops dead on the first short pallet
//     is a gate people stop using.
//
//   - THE COUNT IS IN THE UNIT THE PURCHASE WAS MADE IN. An order bought by the
//     piece is counted in pieces. It converts to the item's own unit once, on
//     the way to the ledger, using the item's conversion map — the same path
//     purchase entry uses.
//
//   - WHOEVER BOUGHT IT MAY NOT RECEIVE IT. The rule request #6 exists for,
//     unchanged. It is easier to hold now than before: the buyer records the
//     purchase and the gatekeeper receives it, two jobs that were always going
//     to be different people.

import (
	"context"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/ledger"
	"github.com/netsphere/fnv-platform/backend/internal/platform/storage"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
	"github.com/netsphere/fnv-platform/backend/internal/platform/uom"
)

// awaiting is one purchase line the gatekeeper has still to receive.
type awaiting struct {
	PurchaseLineID uuid.UUID `json:"purchaseLineId"`
	PurchaseID     uuid.UUID `json:"purchaseId"`
	ItemID         uuid.UUID `json:"itemId"`
	NameEn         string    `json:"nameEn"`
	NameHi         string    `json:"nameHi"`
	VendorID       uuid.UUID `json:"vendorId"`
	VendorName     string    `json:"vendorName"`
	// What was bought, in the unit it was bought in — which is what the
	// gatekeeper should be counting.
	ExpectedQty string `json:"expectedQty"`
	UOM         string `json:"uom"`
	Rate        string `json:"rate"`
	ItemBaseUOM string `json:"itemBaseUom"`
	BoughtBy    string `json:"boughtBy"`
	BoughtAt    string `json:"boughtAt"`
	// True when the caller recorded this purchase, so the screen can say why
	// they cannot receive it rather than letting them tap and get a 403.
	BoughtByMe bool `json:"boughtByMe"`
}

// listAwaiting returns the day's purchases that have not been received yet.
//
// This is the list that did not exist: the app used to fetch every purchase and
// every stock-in for the date and diff them client-side, which is why receiving
// began with a person deciding what to key rather than with a list of work.
func listAwaiting(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		date := r.URL.Query().Get("date")
		if date == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "date is required")
			return
		}
		caller, _ := httpapi.IdentityFromContext(r.Context())
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "gate pass list failed")
			return
		}
		defer tx.Rollback(r.Context())

		rows, err := tx.Query(r.Context(), `
			SELECT pl.id, p.id, pl.item_id, i.name_en, i.name_hi, p.vendor_id, v.name,
			       -- The ENTERED pair when the purchase was converted: three
			       -- trays are stored as "60 piece", but three trays are what
			       -- comes off the lorry and what the vendor's docket says.
			       -- Counting sixty avocados against a docket saying three is
			       -- the miscount this gate exists to catch.
			       trim_scale(COALESCE(pl.entered_qty, pl.qty))::text,
			       COALESCE(NULLIF(pl.entered_uom, ''), pl.uom),
			       trim_scale(pl.rate)::text, i.base_uom,
			       COALESCE(u.name, ''), p.purchase_datetime::text,
			       COALESCE(p.created_by = $2, FALSE)
			FROM purchase_lines pl
			JOIN purchases p ON p.tenant_id = pl.tenant_id AND p.id = pl.purchase_id
			JOIN items i     ON i.tenant_id = pl.tenant_id AND i.id = pl.item_id
			JOIN vendors v   ON v.tenant_id = p.tenant_id AND v.id = p.vendor_id
			LEFT JOIN users u ON u.tenant_id = p.tenant_id AND u.id = p.created_by
			WHERE pl.tenant_id = current_tenant()
			  AND p.fulfilment_date = $1::date AND p.status = 'active'
			  -- Not yet received. A voided receipt does not count as received,
			  -- or a mis-keyed one could never be redone.
			  AND NOT EXISTS (
			        SELECT 1 FROM stock_ins s
			        WHERE s.tenant_id = pl.tenant_id AND s.purchase_line_id = pl.id)
			ORDER BY v.name, i.name_en`, date, caller.UserID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "gate pass list failed")
			return
		}
		defer rows.Close()
		out := []awaiting{}
		for rows.Next() {
			var a awaiting
			// 14 cols / 14 scans.
			if err := rows.Scan(&a.PurchaseLineID, &a.PurchaseID, &a.ItemID, &a.NameEn, &a.NameHi,
				&a.VendorID, &a.VendorName, &a.ExpectedQty, &a.UOM, &a.Rate, &a.ItemBaseUOM,
				&a.BoughtBy, &a.BoughtAt, &a.BoughtByMe); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "gate pass list failed")
				return
			}
			out = append(out, a)
		}
		if rows.Err() != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "gate pass list failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"awaiting": out})
	}
}

// receiveAtGate records what actually arrived against one purchase line.
//
// Multipart, because the photographs ride with the count: a two-step "record,
// then attach" leaves receipts with no evidence whenever the second call is
// forgotten, and the evidence is the whole point on a disputed delivery.
func receiveAtGate(d modules.Deps, store storage.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		lineID, err := uuid.Parse(chi.URLParam(r, "purchaseLineID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid purchase line id")
			return
		}
		if err := r.ParseMultipartForm(128 << 20); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "expected a multipart form")
			return
		}
		received, err := dec.New(r.FormValue("receivedQty"))
		if err != nil || received.IsNegative() {
			httpapi.WriteError(w, http.StatusBadRequest, "receivedQty must be a quantity of zero or more")
			return
		}
		damaged := dec.Zero
		if raw := strings.TrimSpace(r.FormValue("damagedQty")); raw != "" {
			damaged, err = dec.New(raw)
			if err != nil || damaged.IsNegative() {
				httpapi.WriteError(w, http.StatusBadRequest, "damagedQty must be a quantity of zero or more")
				return
			}
		}
		if damaged.GreaterThan(received) {
			httpapi.WriteError(w, http.StatusBadRequest,
				"more was marked damaged than arrived — the damaged quantity is part of what was received, not on top of it")
			return
		}
		crateCount := 0
		if raw := strings.TrimSpace(r.FormValue("crateCount")); raw != "" {
			if n, cerr := dec.New(raw); cerr == nil && !n.IsNegative() {
				crateCount = int(n.IntPart())
			}
		}
		issueKind := strings.TrimSpace(r.FormValue("issueKind"))
		remarks := strings.TrimSpace(r.FormValue("remarks"))

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "gate pass failed")
			return
		}
		defer tx.Rollback(ctx)

		// FOR UPDATE: two gatekeepers on the same pallet must not both receive it.
		var purchaseID, itemID, vendorID uuid.UUID
		var expected, rate dec.D
		var lineUOM, baseUOM, date string
		var conversions []byte
		var crateKg *dec.D
		var boughtBy *uuid.UUID
		if err := tx.QueryRow(ctx, `
			SELECT p.id, pl.item_id, p.vendor_id,
			       COALESCE(pl.entered_qty, pl.qty), pl.rate,
			       -- Must match the unit the LIST showed, or the gatekeeper
			       -- counts trays and the server reads the figure as pieces.
			       COALESCE(NULLIF(pl.entered_uom, ''), pl.uom),
			       i.base_uom, i.uom_conversions, i.crate_kg,
			       p.fulfilment_date::text, p.created_by
			FROM purchase_lines pl
			JOIN purchases p ON p.tenant_id = pl.tenant_id AND p.id = pl.purchase_id
			JOIN items i     ON i.tenant_id = pl.tenant_id AND i.id = pl.item_id
			WHERE pl.tenant_id = current_tenant() AND pl.id = $1 AND p.status = 'active'
			FOR UPDATE OF pl`, lineID).
			Scan(&purchaseID, &itemID, &vendorID, &expected, &rate, &lineUOM,
				&baseUOM, &conversions, &crateKg, &date, &boughtBy); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "purchase line not found")
			return
		}

		// The rule request #6 exists for. Easier to hold here than before: the
		// buyer records the purchase and somebody else receives it.
		if boughtBy != nil && *boughtBy == caller.UserID {
			httpapi.WriteError(w, http.StatusForbidden,
				"you recorded this purchase, so you cannot also receive it at the gate — someone else has to check the goods in")
			return
		}

		var already bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (SELECT 1 FROM stock_ins
			               WHERE tenant_id = current_tenant() AND purchase_line_id = $1)`,
			lineID).Scan(&already); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "gate pass failed")
			return
		}
		if already {
			httpapi.WriteError(w, http.StatusConflict,
				"this delivery has already been received — the count is recorded once, so it cannot be re-entered to clear a discrepancy. An Admin can correct the quantity with a stock adjustment.")
			return
		}

		// What enters stock, in the item's own unit. The gatekeeper counts in
		// the unit the purchase was made in; converting here is the single
		// place that translation happens.
		good := dec.Qty(received.Sub(damaged))
		goodBase, ok := toItemUnit(good, lineUOM, baseUOM, conversions, crateKg)
		if !ok {
			httpapi.WriteError(w, http.StatusBadRequest,
				"this item has no conversion for \""+lineUOM+"\", so what arrived cannot be turned into "+
					baseUOM+" — add the conversion on the item first")
			return
		}
		// Damaged converts too. It is written to stock_ins beside qty, under
		// that row's single `uom` column — leaving it in the counted unit would
		// put "2 tray" next to "58 piece" and call both pieces. The ticket keeps
		// the counted figures instead: it carries its own uom, so what the
		// gatekeeper actually saw survives there.
		damagedBase, ok := toItemUnit(dec.Qty(damaged), lineUOM, baseUOM, conversions, crateKg)
		if !ok {
			httpapi.WriteError(w, http.StatusBadRequest,
				"this item has no conversion for \""+lineUOM+"\", so the damaged quantity cannot be turned into "+
					baseUOM+" — add the conversion on the item first")
			return
		}
		// Both gate figures describe what was COUNTED, so they belong in the
		// counted unit — but this row is stamped base-unit. Convert them with
		// the rest; the ticket preserves the counted view.
		expectedBase, okE := toItemUnit(dec.Qty(expected), lineUOM, baseUOM, conversions, crateKg)
		receivedBase, okR := toItemUnit(dec.Qty(received), lineUOM, baseUOM, conversions, crateKg)
		if !okE || !okR {
			httpapi.WriteError(w, http.StatusBadRequest,
				"this item has no conversion for \""+lineUOM+"\" — add the conversion on the item first")
			return
		}

		stockInID := uuid.New()
		if _, err := tx.Exec(ctx, `
			INSERT INTO stock_ins (tenant_id, id, fulfilment_date, vendor_id, purchase_line_id, item_id,
				crate_count, qty, uom, damaged_qty, rate, crates_taken, created_by,
				gate_recorded_qty, gate_verified_qty, gate_by, gate_at, gate_note, status, confirmed_at)
			VALUES (current_tenant(), $1, $2::date, $3, $4, $5, $6, $7, $8, $9, $10, 0, $11,
				$12, $13, $11, now(), $14, 'confirmed', now())`,
			stockInID, date, vendorID, lineID, itemID,
			crateCount, goodBase, baseUOM, damagedBase, rate, caller.UserID,
			expectedBase, receivedBase, remarks); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "gate pass failed")
			return
		}

		// Photographs. Several, hung off the receipt — and off the ticket too
		// when one is raised, because the picture of a short pallet is the
		// evidence the Admin decides on.
		mediaIDs, err := storeGatePhotos(ctx, tx, r, store, stockInID, caller.UserID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "the photos could not be stored")
			return
		}

		// Stock and money, in one posting set. The vendor is credited for what
		// ARRIVED, not what was claimed — paying for the claim is the hole the
		// gate exists to close.
		excess, err := excessFor(ctx, tx, date, itemID, goodBase)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "gate pass failed")
			return
		}
		amount := dec.Money(goodBase.Mul(rate))
		postings := []ledger.Posting{
			{
				Account: ledger.Account{Kind: ledger.VendorKhata, Key: vendorID.String()},
				Delta:   amount, RefType: "stock_in", RefID: stockInID.String(),
			},
			{
				// Received stock lands in grade A, not an ungraded (U) staging
				// bucket: the warehouse treats everything as good on arrival and
				// only DOWN-grades to B (or waste) later, from the stock screen,
				// once it has been looked at. There is no separate grading step.
				Account: ledger.Account{Kind: ledger.StockItem, Key: itemID.String() + "/A"},
				Delta:   goodBase, RefType: "stock_in", RefID: stockInID.String(),
			},
		}
		if err := ledger.Post(ctx, tx, postings...); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "gate pass failed")
			return
		}
		if _, err := tx.Exec(ctx, `
			UPDATE stock_ins SET excess_qty = $2 WHERE tenant_id = current_tenant() AND id = $1`,
			stockInID, excess); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "gate pass failed")
			return
		}

		// A discrepancy raises a ticket and the gatekeeper moves on.
		ticketID, kind := raiseTicketIfNeeded(ctx, tx, ticketInput{
			stockInID: stockInID, itemID: itemID, vendorID: vendorID, date: date,
			expected: expected, received: received, damaged: damaged, uom: lineUOM,
			remarks: remarks, issueKind: issueKind, raisedBy: caller.UserID,
			mediaIDs: mediaIDs,
		})
		if kind == "" && issueKind != "" {
			httpapi.WriteError(w, http.StatusBadRequest,
				"\""+issueKind+"\" is not a kind of problem this can record")
			return
		}

		if err := audit.Record(ctx, tx, caller.UserID, "stock_in.gate_pass", "stock_in", stockInID.String(),
			map[string]any{"expectedQty": expected.String(), "uom": lineUOM},
			map[string]any{"receivedQty": received.String(), "damagedQty": damaged.String(),
				"enteredStock": goodBase.String(), "baseUom": baseUOM,
				"crateCount": crateCount, "photos": len(mediaIDs), "ticket": ticketID}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "gate pass failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "gate pass failed")
			return
		}

		resp := map[string]any{
			"ok": true, "stockInId": stockInID,
			"enteredStock": goodBase.String(), "baseUom": baseUOM,
			"excessQty": excess.String(), "khataCredit": amount.String(),
			"photos": len(mediaIDs),
		}
		if ticketID != uuid.Nil {
			resp["ticketId"] = ticketID
			resp["ticketKind"] = kind
		}
		httpapi.WriteJSON(w, http.StatusCreated, resp)
	}
}

// toItemUnit delegates to the shared rule. Kept as a thin wrapper so the
// call sites here read unchanged; the logic must live in ONE place —
// packing needs the same conversion and a second copy would drift.
func toItemUnit(qty dec.D, from, baseUOM string, conversions []byte, crateKg *dec.D) (dec.D, bool) {
	return uom.ToItemUnit(qty, from, baseUOM, conversions, crateKg)
}

// storeGatePhotos saves every uploaded photo and links it to the receipt.
func storeGatePhotos(
	ctx context.Context, tx pgx.Tx, r *http.Request, store storage.Store,
	stockInID, callerID uuid.UUID,
) ([]uuid.UUID, error) {
	if r.MultipartForm == nil {
		return nil, nil
	}
	scope, err := tenancy.FromContext(ctx)
	if err != nil {
		return nil, err
	}
	var out []uuid.UUID
	// "photos" for several, "file" for one — the mobile client sends whichever
	// its picker produced, and a gatekeeper with one picture should not have to
	// know the difference.
	for _, field := range []string{"photos", "file"} {
		for _, header := range r.MultipartForm.File[field] {
			f, err := header.Open()
			if err != nil {
				return nil, err
			}
			id := uuid.New()
			key := storage.Key(scope.TenantID, "gate_proof", id, timeNow())
			if err := store.Put(ctx, key, f); err != nil {
				f.Close()
				return nil, err
			}
			f.Close()
			mime := header.Header.Get("Content-Type")
			if mime == "" {
				mime = "application/octet-stream"
			}
			if _, err := tx.Exec(ctx, `
				INSERT INTO media_assets (tenant_id, id, kind, filename, mime, size_bytes, storage_key, created_by)
				VALUES (current_tenant(), $1, 'gate_proof', $2, $3, $4, $5, $6)`,
				id, header.Filename, mime, header.Size, key, callerID); err != nil {
				return nil, err
			}
			if _, err := tx.Exec(ctx, `
				INSERT INTO media_links (tenant_id, id, media_id, entity_type, entity_id, created_by)
				VALUES (current_tenant(), $1, $2, 'stock_in', $3, $4)
				ON CONFLICT DO NOTHING`, uuid.New(), id, stockInID, callerID); err != nil {
				return nil, err
			}
			out = append(out, id)
		}
	}
	// The first photo also fills the single-column slot the gate already had,
	// so the existing Admin proof viewer keeps working unchanged.
	if len(out) > 0 {
		if _, err := tx.Exec(ctx, `
			UPDATE stock_ins SET gate_proof_media_id = $2
			WHERE tenant_id = current_tenant() AND id = $1 AND gate_proof_media_id IS NULL`,
			stockInID, out[0]); err != nil {
			return nil, err
		}
	}
	return out, nil
}
