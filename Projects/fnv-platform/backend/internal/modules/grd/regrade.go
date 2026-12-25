package grd

// Re-grading: produce that changes after it has been graded.
//
// Grading splits a receipt once, on the day it arrives. Nothing expressed what
// happens next — Grade A that sits two days and becomes Grade B, or becomes
// nothing at all. The only route was two unrelated stock adjustments, "-50 from
// A" then "+50 to B", with no link between them, no evidence, and no reference
// to the batch. Two movements that happen to cancel out are not a record.
//
// This is deliberately NOT the correction flow. correctGrading re-splits the
// same batch on the same day and cannot change the total; it is for "I typed it
// wrong this morning". Widening it to cover deterioration would conflate a typo
// with a physical change and the reports could no longer tell them apart.
//
// Two rules:
//
//   - YOU CANNOT MOVE STOCK THAT IS NOT THERE. The quantity is checked against
//     the grade's live balance. Packed stock is excluded from that balance
//     already, so this cannot quietly re-grade produce that is committed to an
//     order and sitting on a pallet by the door.
//
//   - A REASON IS REQUIRED. This is the same rule the audited stock adjustment
//     has, for the same reason: a movement with no "why" is indistinguishable
//     from a mistake six weeks later.

import (
	"encoding/json"
	"net/http"
	"strings"

	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/ledger"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

var regradeFrom = map[string]bool{"A": true, "B": true, "U": true}
var regradeTo = map[string]bool{"A": true, "B": true, "U": true, "reject": true}

// regradeStock moves a quantity from one grade to another, or to waste.
func regradeStock(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ItemID    uuid.UUID `json:"itemId"`
			FromGrade string    `json:"fromGrade"`
			ToGrade   string    `json:"toGrade"`
			Qty       string    `json:"qty"`
			Reason    string    `json:"reason"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.ItemID == uuid.Nil {
			httpapi.WriteError(w, http.StatusBadRequest, "itemId, fromGrade, toGrade and qty are required")
			return
		}
		if !regradeFrom[req.FromGrade] {
			httpapi.WriteError(w, http.StatusBadRequest, "fromGrade must be A, B or U")
			return
		}
		if !regradeTo[req.ToGrade] {
			httpapi.WriteError(w, http.StatusBadRequest, "toGrade must be A, B, U or reject")
			return
		}
		if req.FromGrade == req.ToGrade {
			httpapi.WriteError(w, http.StatusBadRequest, "that is not a movement — the grades are the same")
			return
		}
		qty, err := dec.New(req.Qty)
		if err != nil || !qty.IsPositive() {
			httpapi.WriteError(w, http.StatusBadRequest, "qty must be a positive number")
			return
		}
		qty = dec.Qty(qty)
		reason := strings.TrimSpace(req.Reason)
		if reason == "" {
			httpapi.WriteError(w, http.StatusBadRequest,
				"a reason is required — six weeks from now this movement is indistinguishable from a mistake without one")
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "re-grade failed")
			return
		}
		defer tx.Rollback(ctx)

		var itemName string
		if err := tx.QueryRow(ctx, `
			SELECT name_en FROM items
			WHERE tenant_id = current_tenant() AND id = $1 AND status = 'active'`,
			req.ItemID).Scan(&itemName); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "unknown item")
			return
		}

		// You cannot move stock that is not there. Packed stock lives in its own
		// account and is excluded from this balance already, so a re-grade
		// cannot quietly touch produce committed to an order.
		var available dec.D
		if err := tx.QueryRow(ctx, `
			SELECT COALESCE(cached_balance, 0) FROM ledger_accounts
			WHERE tenant_id = current_tenant() AND kind = 'stock_item' AND key = $1`,
			req.ItemID.String()+"/"+req.FromGrade).Scan(&available); err != nil {
			available = dec.Zero
		}
		if qty.GreaterThan(available) {
			httpapi.WriteError(w, http.StatusConflict,
				"there is only "+dec.Qty(available).String()+" in grade "+req.FromGrade+
					" — you cannot re-grade produce that is not there")
			return
		}

		regradeID := uuid.New()
		if _, err := tx.Exec(ctx, `
			INSERT INTO regrade_records (tenant_id, id, item_id, from_grade, to_grade, qty, reason, created_by)
			VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7)`,
			regradeID, req.ItemID, req.FromGrade, req.ToGrade, qty, reason, caller.UserID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "re-grade failed")
			return
		}

		// One posting out of the grade it left. Where it became waste there is
		// no second posting: reject is not a stock account, it leaves the
		// ledger — the same way grading's reject quantity does.
		postings := []ledger.Posting{{
			Account: ledger.Account{Kind: ledger.StockItem, Key: req.ItemID.String() + "/" + req.FromGrade},
			Delta:   qty.Neg(), RefType: "regrade", RefID: regradeID.String(),
		}}
		if req.ToGrade != "reject" {
			postings = append(postings, ledger.Posting{
				Account: ledger.Account{Kind: ledger.StockItem, Key: req.ItemID.String() + "/" + req.ToGrade},
				Delta:   qty, RefType: "regrade", RefID: regradeID.String(),
			})
		} else {
			if _, err := tx.Exec(ctx, `
				INSERT INTO wastage_records (tenant_id, id, source, ref_id, item_id, qty)
				VALUES (current_tenant(), $1, 'regrade', $2, $3, $4)`,
				uuid.New(), regradeID, req.ItemID, qty); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "re-grade failed")
				return
			}
		}
		if err := ledger.Post(ctx, tx, postings...); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "re-grade failed")
			return
		}

		if err := audit.Record(ctx, tx, caller.UserID, "stock.regraded", "item", req.ItemID.String(),
			map[string]any{"grade": req.FromGrade},
			map[string]any{"toGrade": req.ToGrade, "qty": qty.String(), "reason": reason,
				"itemName": itemName}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "re-grade failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "re-grade failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{
			"ok": true, "id": regradeID, "qty": qty.String(),
			"fromGrade": req.FromGrade, "toGrade": req.ToGrade,
		})
	}
}

// listRegrades is the audit trail the client asked for: every grade change,
// with who and why.
func listRegrades(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "re-grade list failed")
			return
		}
		defer tx.Rollback(r.Context())

		rows, err := tx.Query(r.Context(), `
			SELECT rr.id, rr.item_id, i.name_en, rr.from_grade, rr.to_grade,
			       trim_scale(rr.qty)::text, rr.reason, COALESCE(u.name, ''), rr.created_at::text
			FROM regrade_records rr
			JOIN items i ON i.tenant_id = rr.tenant_id AND i.id = rr.item_id
			LEFT JOIN users u ON u.tenant_id = rr.tenant_id AND u.id = rr.created_by
			WHERE rr.tenant_id = current_tenant()
			  AND ($1 = '' OR rr.item_id = NULLIF($1, '')::uuid)
			ORDER BY rr.created_at DESC
			LIMIT 200`, r.URL.Query().Get("itemId"))
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "re-grade list failed")
			return
		}
		defer rows.Close()
		type row struct {
			ID        uuid.UUID `json:"id"`
			ItemID    uuid.UUID `json:"itemId"`
			NameEn    string    `json:"nameEn"`
			FromGrade string    `json:"fromGrade"`
			ToGrade   string    `json:"toGrade"`
			Qty       string    `json:"qty"`
			Reason    string    `json:"reason"`
			By        string    `json:"by"`
			At        string    `json:"at"`
		}
		out := []row{}
		for rows.Next() {
			var x row
			// 9 cols / 9 scans.
			if err := rows.Scan(&x.ID, &x.ItemID, &x.NameEn, &x.FromGrade, &x.ToGrade,
				&x.Qty, &x.Reason, &x.By, &x.At); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "re-grade list failed")
				return
			}
			out = append(out, x)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"regrades": out})
	}
}
