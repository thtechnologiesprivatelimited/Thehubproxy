package stk

// Goods-in tickets, and what the Admin decides to do about them.
//
// There is no general ticket system in this codebase and this does not invent
// one. It follows the shape everything else here uses for a discrepancy: a
// record against the source row, a mandatory human reason, an Admin-only
// decision, and an audit entry — the same pattern as stock_adjustments and the
// gate-mismatch report.
//
// The division of labour is the point. The GATEKEEPER records what physically
// happened and is never asked to judge it: they mark the problem and move to
// the next pallet. The ADMIN decides the commercial consequence, which is a
// different question asked by a different person at a different time.
//
// The decision never touches the count. The gate is recorded once — a
// re-enterable one lets somebody verify 90, see the flag, and re-verify 100 to
// clear it. What a decision can do is move stock back out (a rejection) or
// settle the money (a shortage accepted), both as fresh compensating entries.

import (
	"context"
	"encoding/json"
	"io"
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
)

type ticketInput struct {
	stockInID, itemID, vendorID uuid.UUID
	date                        string
	expected, received, damaged dec.D
	uom, remarks, issueKind     string
	raisedBy                    uuid.UUID
	mediaIDs                    []uuid.UUID
}

var ticketKinds = map[string]bool{
	"shortage": true, "excess": true, "damaged": true,
	"wrong_item": true, "quality": true, "other": true,
}

// raiseTicketIfNeeded creates a ticket when what arrived disagrees with what
// was bought, or when the gatekeeper says so explicitly.
//
// The quantity difference is detected rather than declared: a gatekeeper busy
// enough to skip the "what was wrong" dropdown still gets the shortage on the
// Admin's desk. An explicit kind wins, because "wrong item" and "poor quality"
// are things only a person standing in front of the pallet can know.
func raiseTicketIfNeeded(ctx context.Context, tx pgx.Tx, in ticketInput) (uuid.UUID, string) {
	kind := ""
	switch {
	case in.issueKind != "":
		if !ticketKinds[in.issueKind] {
			return uuid.Nil, ""
		}
		kind = in.issueKind
	case in.damaged.IsPositive():
		kind = "damaged"
	case in.received.LessThan(in.expected):
		kind = "shortage"
	case in.received.GreaterThan(in.expected):
		kind = "excess"
	default:
		return uuid.Nil, ""
	}

	id := uuid.New()
	if _, err := tx.Exec(ctx, `
		INSERT INTO goods_in_tickets (tenant_id, id, stock_in_id, item_id, vendor_id, fulfilment_date,
			kind, expected_qty, received_qty, damaged_qty, uom, remarks, raised_by)
		VALUES (current_tenant(), $1, $2, $3, $4, $5::date, $6, $7, $8, $9, $10, $11, $12)`,
		id, in.stockInID, in.itemID, in.vendorID, in.date,
		kind, in.expected, in.received, in.damaged, in.uom, in.remarks, in.raisedBy); err != nil {
		return uuid.Nil, ""
	}
	// The same photographs, reachable from the ticket. The Admin deciding on a
	// short pallet should not have to go and find the receipt first.
	for _, m := range in.mediaIDs {
		if _, err := tx.Exec(ctx, `
			INSERT INTO media_links (tenant_id, id, media_id, entity_type, entity_id, created_by)
			VALUES (current_tenant(), $1, $2, 'goods_in_ticket', $3, $4)
			ON CONFLICT DO NOTHING`, uuid.New(), m, id, in.raisedBy); err != nil {
			return uuid.Nil, ""
		}
	}
	return id, kind
}

type ticketRow struct {
	ID           uuid.UUID `json:"id"`
	StockInID    uuid.UUID `json:"stockInId"`
	ItemID       uuid.UUID `json:"itemId"`
	NameEn       string    `json:"nameEn"`
	VendorID     uuid.UUID `json:"vendorId"`
	VendorName   string    `json:"vendorName"`
	Date         string    `json:"fulfilmentDate"`
	Kind         string    `json:"kind"`
	ExpectedQty  string    `json:"expectedQty"`
	ReceivedQty  string    `json:"receivedQty"`
	DamagedQty   string    `json:"damagedQty"`
	Difference   string    `json:"difference"`
	UOM          string    `json:"uom"`
	Remarks      string    `json:"remarks"`
	RaisedBy     string    `json:"raisedBy"`
	RaisedAt     string    `json:"raisedAt"`
	Status       string    `json:"status"`
	Decision     *string   `json:"decision"`
	DecisionNote string    `json:"decisionNote"`
	DecidedBy    *string   `json:"decidedBy"`
	DecidedAt    *string   `json:"decidedAt"`
	Photos       int       `json:"photos"`
}

// listTickets returns the Admin's queue, open first.
func listTickets(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		status := r.URL.Query().Get("status")
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "ticket list failed")
			return
		}
		defer tx.Rollback(r.Context())

		rows, err := tx.Query(r.Context(), `
			SELECT t.id, t.stock_in_id, t.item_id, i.name_en, t.vendor_id, v.name,
			       t.fulfilment_date::text, t.kind,
			       trim_scale(t.expected_qty)::text, trim_scale(t.received_qty)::text,
			       trim_scale(t.damaged_qty)::text,
			       trim_scale(t.received_qty - t.damaged_qty - t.expected_qty)::text,
			       t.uom, t.remarks, COALESCE(u.name, ''), t.raised_at::text,
			       t.status, t.decision, t.decision_note,
			       du.name, t.decided_at::text,
			       (SELECT COUNT(*) FROM media_links ml
			         WHERE ml.tenant_id = t.tenant_id
			           AND ml.entity_type = 'goods_in_ticket' AND ml.entity_id = t.id)
			FROM goods_in_tickets t
			JOIN items i    ON i.tenant_id = t.tenant_id AND i.id = t.item_id
			JOIN vendors v  ON v.tenant_id = t.tenant_id AND v.id = t.vendor_id
			LEFT JOIN users u  ON u.tenant_id = t.tenant_id AND u.id = t.raised_by
			LEFT JOIN users du ON du.tenant_id = t.tenant_id AND du.id = t.decided_by
			WHERE t.tenant_id = current_tenant()
			  AND ($1 = '' OR t.status = $1)
			-- Open first, then most recent: the queue is a to-do list, and the
			-- decided ones are history underneath it.
			ORDER BY (t.status = 'open') DESC, t.raised_at DESC`, status)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "ticket list failed")
			return
		}
		defer rows.Close()
		out := []ticketRow{}
		for rows.Next() {
			var t ticketRow
			// 22 cols / 22 scans.
			if err := rows.Scan(&t.ID, &t.StockInID, &t.ItemID, &t.NameEn, &t.VendorID, &t.VendorName,
				&t.Date, &t.Kind, &t.ExpectedQty, &t.ReceivedQty, &t.DamagedQty, &t.Difference,
				&t.UOM, &t.Remarks, &t.RaisedBy, &t.RaisedAt,
				&t.Status, &t.Decision, &t.DecisionNote, &t.DecidedBy, &t.DecidedAt, &t.Photos); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "ticket list failed")
				return
			}
			out = append(out, t)
		}
		if rows.Err() != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "ticket list failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"tickets": out})
	}
}

var ticketDecisions = map[string]bool{
	"accept_received": true, "accept_shortage": true, "reject_delivery": true,
	"return_goods": true, "request_replacement": true,
}

// decideTicket records the Admin's decision and applies whatever it implies.
//
// Only two of the five move anything. Accepting — of the received quantity or
// of a shortage — changes nothing, because the gate already put in what arrived
// and credited the vendor for exactly that; the decision is the Admin saying
// out loud that they are content with it. Rejecting or returning DOES move
// things: the goods leave, so the stock comes back out and the vendor is no
// longer owed for them.
func decideTicket(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ticketID, err := uuid.Parse(chi.URLParam(r, "ticketID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid ticket id")
			return
		}
		var req struct {
			Decision string `json:"decision"`
			Note     string `json:"note"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || !ticketDecisions[req.Decision] {
			httpapi.WriteError(w, http.StatusBadRequest,
				"decision must be accept_received, accept_shortage, reject_delivery, return_goods or request_replacement")
			return
		}
		note := strings.TrimSpace(req.Note)

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "decision failed")
			return
		}
		defer tx.Rollback(ctx)

		var stockInID, itemID, vendorID uuid.UUID
		var status, kind string
		if err := tx.QueryRow(ctx, `
			SELECT stock_in_id, item_id, vendor_id, status, kind
			FROM goods_in_tickets
			WHERE tenant_id = current_tenant() AND id = $1 FOR UPDATE`, ticketID).
			Scan(&stockInID, &itemID, &vendorID, &status, &kind); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "ticket not found")
			return
		}
		if status != "open" {
			httpapi.WriteError(w, http.StatusConflict,
				"this ticket has already been decided; a further correction goes through an Admin stock adjustment")
			return
		}

		// What the gate actually put into stock and onto the khata.
		var entered, rate dec.D
		if err := tx.QueryRow(ctx, `
			SELECT qty, rate FROM stock_ins
			WHERE tenant_id = current_tenant() AND id = $1`, stockInID).Scan(&entered, &rate); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "decision failed")
			return
		}

		reversed := dec.Zero
		if req.Decision == "reject_delivery" || req.Decision == "return_goods" {
			// The goods leave. Compensating entries, never a mutation — the
			// original receipt stays on the record and the reversal sits beside
			// it, which is how every other correction in this system works.
			//
			// The stock may already have been packed. The posting is allowed to
			// take the balance negative rather than silently clamping: a
			// negative that shows is a problem somebody fixes, and a clamp is a
			// problem nobody sees.
			amount := dec.Money(entered.Mul(rate))
			if err := ledger.Post(ctx, tx,
				ledger.Posting{
					// Mirror the gate receipt, which now lands in grade A (not U):
					// rejecting/returning the delivery reverses it out of A.
					Account: ledger.Account{Kind: ledger.StockItem, Key: itemID.String() + "/A"},
					Delta:   entered.Neg(), RefType: "goods_in_ticket", RefID: ticketID.String(),
				},
				ledger.Posting{
					Account: ledger.Account{Kind: ledger.VendorKhata, Key: vendorID.String()},
					Delta:   amount.Neg(), RefType: "goods_in_ticket", RefID: ticketID.String(),
				},
			); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "decision failed")
				return
			}
			reversed = entered
		}

		if _, err := tx.Exec(ctx, `
			UPDATE goods_in_tickets
			SET status = 'decided', decision = $2, decision_note = $3,
			    decided_by = $4, decided_at = now()
			WHERE tenant_id = current_tenant() AND id = $1`,
			ticketID, req.Decision, note, caller.UserID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "decision failed")
			return
		}

		if err := audit.Record(ctx, tx, caller.UserID, "goods_in_ticket.decided", "goods_in_ticket", ticketID.String(),
			map[string]any{"kind": kind, "status": "open"},
			map[string]any{"decision": req.Decision, "note": note,
				"stockReversed": reversed.String()}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "decision failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "decision failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"ok": true, "decision": req.Decision, "stockReversed": reversed.String(),
		})
	}
}

// ticketPhotos lists the evidence hanging off a ticket, so the Admin can look
// before deciding rather than deciding and then looking.
func ticketPhotos(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ticketID, err := uuid.Parse(chi.URLParam(r, "ticketID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid ticket id")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "photo list failed")
			return
		}
		defer tx.Rollback(r.Context())

		rows, err := tx.Query(r.Context(), `
			SELECT ml.media_id, m.filename, m.mime
			FROM media_links ml
			JOIN media_assets m ON m.tenant_id = ml.tenant_id AND m.id = ml.media_id
			WHERE ml.tenant_id = current_tenant()
			  AND ml.entity_type = 'goods_in_ticket' AND ml.entity_id = $1
			ORDER BY m.created_at`, ticketID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "photo list failed")
			return
		}
		defer rows.Close()
		type photo struct {
			MediaID  uuid.UUID `json:"mediaId"`
			Filename string    `json:"filename"`
			Mime     string    `json:"mime"`
		}
		out := []photo{}
		for rows.Next() {
			var p photo
			if err := rows.Scan(&p.MediaID, &p.Filename, &p.Mime); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "photo list failed")
				return
			}
			out = append(out, p)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"photos": out})
	}
}

// ticketPhoto serves one photo's bytes.
//
// Served from here rather than the general /media route on purpose: that route
// is GRD-scoped, which a Supervisor also holds, and goods-in evidence belongs to
// the Admin deciding the ticket. The media_links row is part of the predicate,
// so a media id from somewhere else cannot be read through this door.
func ticketPhoto(d modules.Deps, store storage.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ticketID, err := uuid.Parse(chi.URLParam(r, "ticketID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid ticket id")
			return
		}
		mediaID, err := uuid.Parse(chi.URLParam(r, "mediaID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid media id")
			return
		}
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "photo failed")
			return
		}
		defer tx.Rollback(ctx)

		var key, mime string
		if err := tx.QueryRow(ctx, `
			SELECT m.storage_key, m.mime
			FROM media_links ml
			JOIN media_assets m ON m.tenant_id = ml.tenant_id AND m.id = ml.media_id
			WHERE ml.tenant_id = current_tenant()
			  AND ml.entity_type = 'goods_in_ticket' AND ml.entity_id = $1 AND ml.media_id = $2`,
			ticketID, mediaID).Scan(&key, &mime); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "no such photo on this ticket")
			return
		}
		rc, err := store.Get(ctx, key)
		if err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "the photo is missing from storage")
			return
		}
		defer rc.Close()
		w.Header().Set("Content-Type", mime)
		// Never cached by a shared proxy: this is evidence in a theft control.
		w.Header().Set("Cache-Control", "private, no-store")
		w.WriteHeader(http.StatusOK)
		_, _ = io.Copy(w, rc)
	}
}
