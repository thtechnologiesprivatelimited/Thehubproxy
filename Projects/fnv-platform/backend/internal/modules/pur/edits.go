package pur

// FR-PUR-11: purchase-entry edit + Admin post-stock-in correction.
//
// Two write paths, both ledger-safe:
//
//  1. editPurchase (PATCH /purchases/{id}) — a plain correction of a purchase
//     BEFORE any of its lines has a confirmed stock-in. The purchase_lines are
//     not ledger rows, so their qty/rate/amount can be updated in place. The
//     only thing that has posted at this point is the crate delta (at purchase
//     save, FR-PUR-10); if crates_taken changes we post a COMPENSATING
//     crate-ledger delta (never edit the old entry). Any PUR-write role.
//
//  2. adminCorrectPurchase (POST /purchases/{id}/admin-correct) — the
//     "audit-logged Admin correction" the void path promises once a stock-in
//     is confirmed. Admin only (route Need = Full; a Supervisor-level role has
//     PUR=Write and gets 403). It posts compensating reversals for everything
//     that a confirmed purchase put on the ledger — the vendor_khata credit,
//     the stock_item /U delta, and the crate delta — as new append-only
//     entries, then marks the purchase voided. The Admin re-enters the fixed
//     purchase via POST /purchases separately.

import (
	"context"
	"encoding/json"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/ledger"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

// editLine carries an in-place edit of one purchase line (pre-stock-in).
// A field left nil keeps the current value; amount is always recomputed
// qty*rate so it can never drift from the line's own numbers.
type editLine struct {
	LineID      uuid.UUID `json:"lineId"`
	Qty         *string   `json:"qty"`
	Rate        *string   `json:"rate"`
	CratesTaken *int      `json:"cratesTaken"`
}

// editPurchase edits a purchase that has NO confirmed stock-in yet. Once any
// line has a stock_in_id the entry is frozen — the caller is pointed at the
// Admin correction (same 409 the void path uses).
func editPurchase(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		purchaseID, err := uuid.Parse(chi.URLParam(r, "purchaseID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid purchase id")
			return
		}
		var req struct {
			Lines []editLine `json:"lines"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || len(req.Lines) == 0 {
			httpapi.WriteError(w, http.StatusBadRequest, "lines are required")
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "edit failed")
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
			httpapi.WriteError(w, http.StatusConflict, "purchase is voided")
			return
		}

		// The edit is only legal while nothing has posted to stock/khata, i.e.
		// no line has a confirmed stock-in (FR-PUR-11).
		var stockedIn bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (SELECT 1 FROM purchase_lines
			WHERE tenant_id = current_tenant() AND purchase_id = $1 AND stock_in_id IS NOT NULL)`,
			purchaseID).Scan(&stockedIn); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "edit failed")
			return
		}
		if stockedIn {
			httpapi.WriteError(w, http.StatusConflict, "stock-in confirmed; use the Admin correction")
			return
		}

		// Load the current lines so we can diff and audit before/after.
		type curLine struct {
			itemID     uuid.UUID
			qty, rate  dec.D
			amount     dec.D
			crates     int
			rateStatus string
		}
		cur := map[uuid.UUID]curLine{}
		rows, err := tx.Query(ctx, `
			SELECT id, item_id, qty, rate, amount, crates_taken, rate_status
			FROM purchase_lines WHERE tenant_id = current_tenant() AND purchase_id = $1`, purchaseID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "edit failed")
			return
		}
		for rows.Next() {
			var id uuid.UUID
			var c curLine
			if err := rows.Scan(&id, &c.itemID, &c.qty, &c.rate, &c.amount, &c.crates, &c.rateStatus); err != nil {
				rows.Close()
				httpapi.WriteError(w, http.StatusInternalServerError, "edit failed")
				return
			}
			cur[id] = c
		}
		rows.Close()

		before := map[string]any{}
		after := map[string]any{}
		oldCrateTotal, newCrateTotal := 0, 0
		for _, c := range cur {
			oldCrateTotal += c.crates
		}

		for _, e := range req.Lines {
			c, ok := cur[e.LineID]
			if !ok {
				httpapi.WriteError(w, http.StatusBadRequest, "line does not belong to this purchase")
				return
			}
			newQty, newRate, newCrates := c.qty, c.rate, c.crates
			if e.Qty != nil {
				q, err := dec.New(*e.Qty)
				if err != nil || !q.IsPositive() {
					httpapi.WriteError(w, http.StatusBadRequest, "qty must be a positive number")
					return
				}
				newQty = dec.Qty(q)
			}
			if e.Rate != nil {
				rt, err := dec.New(*e.Rate)
				if err != nil || !rt.IsPositive() {
					httpapi.WriteError(w, http.StatusBadRequest, "rate must be a positive number")
					return
				}
				newRate = dec.Money(rt)
			}
			if e.CratesTaken != nil {
				if *e.CratesTaken < 0 {
					httpapi.WriteError(w, http.StatusBadRequest, "cratesTaken cannot be negative")
					return
				}
				newCrates = *e.CratesTaken
			}
			newAmount := dec.Money(newQty.Mul(newRate))

			before[e.LineID.String()] = map[string]any{
				"qty": c.qty.String(), "rate": c.rate.String(),
				"amount": c.amount.String(), "cratesTaken": c.crates,
			}
			after[e.LineID.String()] = map[string]any{
				"qty": newQty.String(), "rate": newRate.String(),
				"amount": newAmount.String(), "cratesTaken": newCrates,
			}

			if _, err := tx.Exec(ctx, `
				UPDATE purchase_lines SET qty = $2, rate = $3, amount = $4, crates_taken = $5
				WHERE tenant_id = current_tenant() AND id = $1`,
				e.LineID, newQty, newRate, newAmount, newCrates); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "edit failed")
				return
			}
			cur[e.LineID] = curLine{itemID: c.itemID, qty: newQty, rate: newRate, amount: newAmount, crates: newCrates, rateStatus: c.rateStatus}
		}
		for _, c := range cur {
			newCrateTotal += c.crates
		}

		// If total crates changed, post a COMPENSATING crate delta rather than
		// touching the original save entry (append-only). Keeps the vendor
		// crate balance exact.
		if delta := newCrateTotal - oldCrateTotal; delta != 0 {
			if err := ledger.Post(ctx, tx, ledger.Posting{
				Account: ledger.Account{Kind: ledger.CrateVendor, Key: vendorID.String() + "/crate"},
				Delta:   dec.FromInt(int64(delta)),
				RefType: "purchase_edit", RefID: purchaseID.String(), CreatedBy: caller.UserID,
			}); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "edit failed; check the vendor crate balance")
				return
			}
		}

		if err := audit.Record(ctx, tx, caller.UserID, "purchase.edited", "purchase", purchaseID.String(), before, after); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "edit failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "edit failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}

// confirmedLine is one purchase line that has a confirmed stock-in; the
// reversal reads the stock_in's own qty/rate/item so tare and any rate
// finalization are reflected exactly (zero-drift).
type confirmedLine struct {
	stockInID uuid.UUID
	itemID    uuid.UUID
	netQty    dec.D
	rate      dec.D
}

// adminCorrectPurchase is the Admin-only post-stock-in correction. It voids a
// CONFIRMED purchase by posting compensating reversals for every ledger fact
// the purchase produced, all as new append-only entries in one transaction:
//
//	vendor_khata  key={vendorID}         −(netQty*rate)  per confirmed line  ref purchase_correction
//	stock_item    key={itemID}/U         −netQty         per confirmed line  ref purchase_correction
//	crate_vendor  key={vendorID}/crate   −totalCrates    once                ref purchase_correction
//
// The purchase is then marked voided and the action audited. The Admin
// re-enters the corrected purchase via POST /purchases separately.
func adminCorrectPurchase(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		purchaseID, err := uuid.Parse(chi.URLParam(r, "purchaseID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid purchase id")
			return
		}
		var req struct {
			Reason string `json:"reason"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "correction failed")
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

		// A correction is only meaningful once a stock-in is confirmed; the
		// pre-stock-in path is the plain edit/void.
		lines, gradedItems, totalCrates, err := confirmedLinesFor(ctx, tx, purchaseID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "correction failed")
			return
		}
		if len(lines) == 0 {
			httpapi.WriteError(w, http.StatusConflict, "no confirmed stock-in on this purchase; edit or void it instead")
			return
		}
		// Reversing /U would drive graded buckets inconsistent (grading already
		// consumed the ungraded qty). Correcting a graded receipt is out of
		// scope for this path; require the grading to be corrected first.
		if len(gradedItems) > 0 {
			httpapi.WriteError(w, http.StatusConflict, "stock has already been graded; reverse the grading before correcting this purchase")
			return
		}

		before := map[string]any{"status": status}

		// Compensating reversals per confirmed line: khata credit and /U.
		postings := make([]ledger.Posting, 0, len(lines)*2+1)
		reversedKhata := dec.Zero
		reversedStock := dec.Zero
		for _, l := range lines {
			amount := dec.Money(l.netQty.Mul(l.rate))
			reversedKhata = reversedKhata.Add(amount)
			reversedStock = reversedStock.Add(l.netQty)
			postings = append(postings,
				ledger.Posting{
					Account: ledger.Account{Kind: ledger.VendorKhata, Key: vendorID.String()},
					Delta:   amount.Neg(),
					RefType: "purchase_correction", RefID: purchaseID.String(),
					Meta:      map[string]any{"stockInId": l.stockInID.String(), "qty": l.netQty.String(), "rate": l.rate.String()},
					CreatedBy: caller.UserID,
				},
				ledger.Posting{
					// Received stock lands in grade A now (no ungraded bucket), so a
					// purchase correction reverses it out of A.
					Account: ledger.Account{Kind: ledger.StockItem, Key: l.itemID.String() + "/A"},
					Delta:   l.netQty.Neg(),
					RefType: "purchase_correction", RefID: purchaseID.String(),
					Meta:      map[string]any{"stockInId": l.stockInID.String()},
					CreatedBy: caller.UserID,
				},
			)
		}
		// Crates were posted once at purchase save (ref purchase); reverse the
		// whole taken total.
		if totalCrates > 0 {
			postings = append(postings, ledger.Posting{
				Account: ledger.Account{Kind: ledger.CrateVendor, Key: vendorID.String() + "/crate"},
				Delta:   dec.FromInt(int64(totalCrates)).Neg(),
				RefType: "purchase_correction", RefID: purchaseID.String(), CreatedBy: caller.UserID,
			})
		}
		if err := ledger.Post(ctx, tx, postings...); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "correction failed; ledger reversal rejected")
			return
		}

		if _, err := tx.Exec(ctx, `
			UPDATE purchases SET status = 'voided' WHERE tenant_id = current_tenant() AND id = $1`,
			purchaseID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "correction failed")
			return
		}

		after := map[string]any{
			"status":         "voided",
			"reversedKhata":  reversedKhata.Neg().String(),
			"reversedStockU": reversedStock.Neg().String(),
			"reversedCrates": -totalCrates,
			"correctedBy":    caller.UserID.String(),
			"reason":         req.Reason,
		}
		if err := audit.Record(ctx, tx, caller.UserID, "purchase.corrected", "purchase", purchaseID.String(), before, after); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "correction failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "correction failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":             true,
			"reversedKhata":  reversedKhata.Neg().String(),
			"reversedStockU": reversedStock.Neg().String(),
			"reversedCrates": -totalCrates,
		})
	}
}

// confirmedLinesFor returns, for a purchase, its confirmed stock-in lines
// (with the stock-in's own net qty + rate + item), the set of items whose
// stock-in has already been graded, and the total crates the purchase took.
func confirmedLinesFor(ctx context.Context, tx pgx.Tx, purchaseID uuid.UUID) ([]confirmedLine, []uuid.UUID, int, error) {
	rows, err := tx.Query(ctx, `
		SELECT s.id, s.item_id, s.qty, s.rate,
		       EXISTS (SELECT 1 FROM grading_records g
		               WHERE g.tenant_id = s.tenant_id AND g.stock_in_id = s.id AND g.status = 'active')
		FROM purchase_lines l
		JOIN stock_ins s ON s.tenant_id = l.tenant_id AND s.id = l.stock_in_id AND s.status = 'confirmed'
		WHERE l.tenant_id = current_tenant() AND l.purchase_id = $1`, purchaseID)
	if err != nil {
		return nil, nil, 0, err
	}
	defer rows.Close()

	var lines []confirmedLine
	var graded []uuid.UUID
	for rows.Next() {
		var l confirmedLine
		var isGraded bool
		if err := rows.Scan(&l.stockInID, &l.itemID, &l.netQty, &l.rate, &isGraded); err != nil {
			return nil, nil, 0, err
		}
		lines = append(lines, l)
		if isGraded {
			graded = append(graded, l.itemID)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, nil, 0, err
	}

	var totalCrates int
	if err := tx.QueryRow(ctx, `
		SELECT COALESCE(SUM(crates_taken), 0) FROM purchase_lines
		WHERE tenant_id = current_tenant() AND purchase_id = $1`, purchaseID).Scan(&totalCrates); err != nil {
		return nil, nil, 0, err
	}
	return lines, graded, totalCrates, nil
}
