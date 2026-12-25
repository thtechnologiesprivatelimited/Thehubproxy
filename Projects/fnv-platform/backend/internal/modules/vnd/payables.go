package vnd

// Releasing payment for goods bought on khata.
//
// Cash at the mandi is untouched: the buyer has already handed over notes, and
// pretending otherwise would make the khata disagree with reality. This is the
// credit half — where the money leaves later, and the client's rule is that it
// leaves only after somebody has seen the goods.
//
// That rule is already half-enforced by the shape of the ledger. A vendor is
// credited when a delivery passes the GATE, not when the purchase is recorded,
// so an unreceived purchase creates no liability and there is nothing to pay.
// What was missing is the other half: a list of what is now payable, the amount
// computed from what actually arrived, and a block on paying while somebody is
// still arguing about it.
//
// Two decisions:
//
//   - THE AMOUNT COMES FROM THE GATE, not the purchase. A buyer recording 100
//     and a gatekeeper counting 90 must produce a payment of 90 — paying the
//     claim is the hole the whole goods-in control exists to close.
//
//   - AN OPEN TICKET BLOCKS RELEASE. A short or damaged delivery is a question
//     about how much is owed, and paying while it is open answers that question
//     by accident. Deciding the ticket unblocks it; the Admin can decide and
//     release in either order.

import (
	"encoding/json"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/ledger"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

type payable struct {
	PurchaseID uuid.UUID `json:"purchaseId"`
	VendorID   uuid.UUID `json:"vendorId"`
	VendorName string    `json:"vendorName"`
	Date       string    `json:"fulfilmentDate"`
	// What the goods that ACTUALLY ARRIVED are worth, from the gate.
	ReceivedValue string `json:"receivedValue"`
	// Already paid against this purchase, whether at the mandi or since.
	Paid string `json:"paid"`
	Due  string `json:"due"`
	// Lines still not received. A purchase half-received is not yet payable in
	// full, and saying so is better than quietly paying for the half.
	LinesAwaiting int  `json:"linesAwaiting"`
	OpenTickets   int  `json:"openTickets"`
	Releasable    bool `json:"releasable"`
	// Why not, when it is not — so the screen never shows a dead button.
	BlockedBecause string `json:"blockedBecause"`
}

// listPayables returns credit purchases whose goods have arrived.
func listPayables(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		date := r.URL.Query().Get("date")
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "payables failed")
			return
		}
		defer tx.Rollback(r.Context())

		rows, err := tx.Query(r.Context(), `
			SELECT p.id, p.vendor_id, v.name, p.fulfilment_date::text,
			       trim_scale(COALESCE(recv.value, 0))::text,
			       trim_scale(COALESCE(paid.total, 0))::text,
			       COALESCE(awaiting.n, 0),
			       COALESCE(tickets.n, 0)
			FROM purchases p
			JOIN vendors v ON v.tenant_id = p.tenant_id AND v.id = p.vendor_id
			-- What arrived, valued at the rate it was bought at. From the GATE:
			-- stock_ins.qty is what the gatekeeper counted, less any damage.
			LEFT JOIN LATERAL (
				SELECT SUM(s.qty * s.rate) AS value
				FROM stock_ins s
				JOIN purchase_lines pl ON pl.tenant_id = s.tenant_id AND pl.id = s.purchase_line_id
				WHERE s.tenant_id = p.tenant_id AND pl.purchase_id = p.id
			) recv ON TRUE
			LEFT JOIN LATERAL (
				SELECT SUM(vp.amount) AS total FROM vendor_payments vp
				WHERE vp.tenant_id = p.tenant_id AND vp.purchase_id = p.id
			) paid ON TRUE
			LEFT JOIN LATERAL (
				SELECT COUNT(*) AS n FROM purchase_lines pl
				WHERE pl.tenant_id = p.tenant_id AND pl.purchase_id = p.id
				  AND NOT EXISTS (SELECT 1 FROM stock_ins s
				                  WHERE s.tenant_id = pl.tenant_id AND s.purchase_line_id = pl.id)
			) awaiting ON TRUE
			LEFT JOIN LATERAL (
				SELECT COUNT(*) AS n FROM goods_in_tickets t
				JOIN stock_ins s ON s.tenant_id = t.tenant_id AND s.id = t.stock_in_id
				JOIN purchase_lines pl ON pl.tenant_id = s.tenant_id AND pl.id = s.purchase_line_id
				WHERE t.tenant_id = p.tenant_id AND pl.purchase_id = p.id AND t.status = 'open'
			) tickets ON TRUE
			WHERE p.tenant_id = current_tenant() AND p.status = 'active'
			  AND ($1 = '' OR p.fulfilment_date = $1::date)
			  -- Nothing received yet is not a payable, it is an order.
			  AND COALESCE(recv.value, 0) > 0
			ORDER BY p.fulfilment_date DESC, v.name`, date)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "payables failed")
			return
		}
		defer rows.Close()
		out := []payable{}
		for rows.Next() {
			var p payable
			// 8 cols / 8 scans.
			if err := rows.Scan(&p.PurchaseID, &p.VendorID, &p.VendorName, &p.Date,
				&p.ReceivedValue, &p.Paid, &p.LinesAwaiting, &p.OpenTickets); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "payables failed")
				return
			}
			due := dec.MustNew(p.ReceivedValue).Sub(dec.MustNew(p.Paid))
			if due.IsNegative() {
				due = dec.Zero
			}
			p.Due = dec.Money(due).String()
			switch {
			case p.OpenTickets > 0:
				p.BlockedBecause = "a goods-in problem is still open on this delivery"
			case !due.IsPositive():
				p.BlockedBecause = "already paid in full"
			case p.LinesAwaiting > 0:
				// Not blocked — just worth saying, because the figure is only
				// what has arrived so far.
				p.Releasable = true
			default:
				p.Releasable = true
			}
			out = append(out, p)
		}
		if rows.Err() != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "payables failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"payables": out})
	}
}

// releasePayment pays a purchase for what actually arrived.
func releasePayment(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		purchaseID, err := uuid.Parse(chi.URLParam(r, "purchaseID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid purchase id")
			return
		}
		var req struct {
			Mode      string `json:"mode"`
			Reference string `json:"reference"`
			Note      string `json:"note"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		if req.Mode == "" {
			req.Mode = "bank"
		}
		switch req.Mode {
		case "cash", "upi", "bank":
		default:
			httpapi.WriteError(w, http.StatusBadRequest, "mode must be cash, upi, or bank")
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "release failed")
			return
		}
		defer tx.Rollback(ctx)

		var vendorID uuid.UUID
		var received, paid dec.D
		var openTickets int
		if err := tx.QueryRow(ctx, `
			SELECT p.vendor_id,
			       COALESCE((SELECT SUM(s.qty * s.rate) FROM stock_ins s
			                 JOIN purchase_lines pl ON pl.tenant_id = s.tenant_id AND pl.id = s.purchase_line_id
			                 WHERE s.tenant_id = p.tenant_id AND pl.purchase_id = p.id), 0),
			       COALESCE((SELECT SUM(vp.amount) FROM vendor_payments vp
			                 WHERE vp.tenant_id = p.tenant_id AND vp.purchase_id = p.id), 0),
			       COALESCE((SELECT COUNT(*) FROM goods_in_tickets t
			                 JOIN stock_ins s ON s.tenant_id = t.tenant_id AND s.id = t.stock_in_id
			                 JOIN purchase_lines pl ON pl.tenant_id = s.tenant_id AND pl.id = s.purchase_line_id
			                 WHERE t.tenant_id = p.tenant_id AND pl.purchase_id = p.id AND t.status = 'open'), 0)
			FROM purchases p
			WHERE p.tenant_id = current_tenant() AND p.id = $1 AND p.status = 'active'
			FOR UPDATE OF p`, purchaseID).Scan(&vendorID, &received, &paid, &openTickets); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "purchase not found")
			return
		}
		if openTickets > 0 {
			httpapi.WriteError(w, http.StatusConflict,
				"a goods-in problem is still open on this delivery — decide it first, "+
					"or the payment answers by accident a question somebody is still asking")
			return
		}
		due := dec.Money(received.Sub(paid))
		if !due.IsPositive() {
			httpapi.WriteError(w, http.StatusConflict,
				"there is nothing outstanding on this purchase")
			return
		}

		paymentID := uuid.New()
		if _, err := tx.Exec(ctx, `
			INSERT INTO vendor_payments (tenant_id, id, vendor_id, purchase_id, amount, mode, reference, note, recorded_by)
			VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8)`,
			paymentID, vendorID, purchaseID, due, req.Mode, req.Reference,
			strings.TrimSpace(req.Note), caller.UserID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "release failed")
			return
		}
		// A payment reduces what the vendor is owed.
		if err := ledger.Post(ctx, tx, ledger.Posting{
			Account: ledger.Account{Kind: ledger.VendorKhata, Key: vendorID.String()},
			Delta:   due.Neg(), RefType: "vendor_payment", RefID: paymentID.String(),
		}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "release failed")
			return
		}
		if _, err := tx.Exec(ctx, `
			UPDATE purchases SET payment_status = 'paid_full'
			WHERE tenant_id = current_tenant() AND id = $1`, purchaseID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "release failed")
			return
		}

		if err := audit.Record(ctx, tx, caller.UserID, "purchase.payment_released", "purchase", purchaseID.String(),
			nil, map[string]any{"amount": due.String(), "mode": req.Mode,
				"receivedValue": received.String(), "reference": req.Reference}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "release failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "release failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{
			"ok": true, "paymentId": paymentID, "amount": due.String(),
		})
	}
}
