package stk

// FR-STK-06 (manual stock adjustment) and FR-STK-12 (physical stock count).
//
// Both write paths nudge on-hand stock outside the normal
// receive→grade→pack→dispatch lifecycle, and both land on the same mechanism:
// a COMPENSATING stock_item ledger delta (append-only, never an edit in place),
// a durable stock_adjustments row recording the WHY (reason is mandatory), and
// an audit entry that surfaces on the item's audit trail. They differ only in
// who may run them and how the delta is derived:
//
//	adjustStock (POST /stock/adjustments) — Admin only (route Need = Full; a
//	  Supervisor-level role has STK=Write and gets 403, TC-STK-04). The caller
//	  supplies a signed delta directly. Overdraw is rejected (ledger's
//	  non-negative stock guard) with the current balance in the message.
//
//	countStock (POST /stock/counts) — any STK-write role, because the Supervisor
//	  runs the count in the field on mobile (TC-STK-11). The caller supplies the
//	  physical counted quantity; the delta posted is counted − system, so
//	  on-hand stock reads the counted value everywhere afterwards. The count is
//	  recorded for the M15 count-variance report and the purchase-list
//	  "not counted in N days" warning (pur reads stock_adjustments source=count).

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/ledger"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

// countableGrade is the set of physical, loose buckets a person can hand-count
// or an Admin can nudge. Packed stock (P) is a reservation, not loose inventory,
// so it is never adjusted through these paths.
var countableGrade = map[string]bool{"A": true, "B": true, "U": true}

// adjustStock is the Admin manual stock adjustment (FR-STK-06, TC-STK-04).
func adjustStock(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ItemID uuid.UUID `json:"itemId"`
			Grade  string    `json:"grade"`
			Delta  string    `json:"delta"`
			Reason string    `json:"reason"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.ItemID == uuid.Nil {
			httpapi.WriteError(w, http.StatusBadRequest, "itemId is required")
			return
		}
		if !countableGrade[req.Grade] {
			httpapi.WriteError(w, http.StatusBadRequest, "grade must be A, B, or U")
			return
		}
		reason := strings.TrimSpace(req.Reason)
		if reason == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "a reason is required")
			return
		}
		delta, err := dec.New(req.Delta)
		if err != nil || delta.IsZero() {
			httpapi.WriteError(w, http.StatusBadRequest, "delta must be a non-zero number")
			return
		}
		delta = dec.Qty(delta)

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "adjustment failed")
			return
		}
		defer tx.Rollback(ctx)

		if err := ensureItem(ctx, tx, req.ItemID); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "item not found")
			return
		}

		res, err := applyStockDelta(ctx, tx, adjustInput{
			itemID: req.ItemID, grade: req.Grade, source: "manual",
			delta: delta, reason: reason, caller: caller.UserID,
		})
		if err != nil {
			writeAdjustErr(w, err)
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "adjustment failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{
			"id": res.id, "grade": req.Grade,
			"systemQty": res.systemQty.String(), "delta": res.delta.String(), "newQty": res.newQty.String(),
		})
	}
}

// countStock is the physical stock count (FR-STK-12, TC-STK-11).
func countStock(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ItemID     uuid.UUID `json:"itemId"`
			Grade      string    `json:"grade"`
			CountedQty string    `json:"countedQty"`
			Reason     string    `json:"reason"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.ItemID == uuid.Nil {
			httpapi.WriteError(w, http.StatusBadRequest, "itemId is required")
			return
		}
		if !countableGrade[req.Grade] {
			httpapi.WriteError(w, http.StatusBadRequest, "grade must be A, B, or U")
			return
		}
		reason := strings.TrimSpace(req.Reason)
		if reason == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "a reason is required")
			return
		}
		counted, err := dec.New(req.CountedQty)
		if err != nil || counted.IsNegative() {
			httpapi.WriteError(w, http.StatusBadRequest, "countedQty must be zero or a positive number")
			return
		}
		counted = dec.Qty(counted)

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "count failed")
			return
		}
		defer tx.Rollback(ctx)

		if err := ensureItem(ctx, tx, req.ItemID); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "item not found")
			return
		}

		res, err := applyStockDelta(ctx, tx, adjustInput{
			itemID: req.ItemID, grade: req.Grade, source: "count",
			counted: &counted, reason: reason, caller: caller.UserID,
		})
		if err != nil {
			writeAdjustErr(w, err)
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "count failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{
			"id": res.id, "grade": req.Grade,
			"systemQty": res.systemQty.String(), "countedQty": counted.String(),
			"variance": res.delta.String(), "newQty": res.newQty.String(),
		})
	}
}

type adjustInput struct {
	itemID  uuid.UUID
	grade   string
	source  string // "manual" | "count"
	delta   dec.D  // source=manual: the signed nudge
	counted *dec.D // source=count: the physical count (delta derived as counted − system)
	reason  string
	caller  uuid.UUID
}

type adjustResult struct {
	id        uuid.UUID
	systemQty dec.D
	delta     dec.D
	newQty    dec.D
}

// applyStockDelta is the mechanism shared by FR-STK-06 and FR-STK-12. It locks
// the item+grade stock account and reads the current balance so both the
// variance (for a count) and the non-negative guard are computed against a
// value no concurrent posting can move; posts the compensating delta when it is
// non-zero (a count that matches exactly posts nothing but is still recorded);
// writes the stock_adjustments row; and audits the action on the item.
func applyStockDelta(ctx context.Context, tx pgx.Tx, in adjustInput) (adjustResult, error) {
	key := in.itemID.String() + "/" + in.grade

	// Ensure the account row exists, then lock + read it. ledger.Post re-locks
	// the same row inside this transaction (re-entrant) and applies the delta.
	if _, err := tx.Exec(ctx, `
		INSERT INTO ledger_accounts (tenant_id, kind, key)
		VALUES (current_tenant(), 'stock_item', $1)
		ON CONFLICT (tenant_id, kind, key) DO NOTHING`, key); err != nil {
		return adjustResult{}, err
	}
	var system dec.D
	if err := tx.QueryRow(ctx, `
		SELECT cached_balance FROM ledger_accounts
		WHERE tenant_id = current_tenant() AND kind = 'stock_item' AND key = $1
		FOR UPDATE`, key).Scan(&system); err != nil {
		return adjustResult{}, err
	}

	delta := in.delta
	if in.source == "count" {
		delta = dec.Qty(in.counted.Sub(system))
	}
	newQty := dec.Qty(system.Add(delta))

	if !delta.IsZero() {
		if err := ledger.Post(ctx, tx, ledger.Posting{
			Account:   ledger.Account{Kind: ledger.StockItem, Key: key},
			Delta:     delta,
			RefType:   "stock_" + in.source, // stock_manual | stock_count
			Meta:      map[string]any{"grade": in.grade, "reason": in.reason},
			CreatedBy: in.caller,
		}); err != nil {
			return adjustResult{}, err
		}
	}

	id := uuid.New()
	if _, err := tx.Exec(ctx, `
		INSERT INTO stock_adjustments
			(tenant_id, id, item_id, grade, source, system_qty, counted_qty, delta, reason, created_by)
		VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9)`,
		id, in.itemID, in.grade, in.source, system, in.counted, delta, in.reason, in.caller); err != nil {
		return adjustResult{}, err
	}

	action := "stock.adjusted"
	if in.source == "count" {
		action = "stock.counted"
	}
	before := map[string]any{"grade": in.grade, "qty": system.String()}
	after := map[string]any{
		"grade": in.grade, "qty": newQty.String(),
		"delta": delta.String(), "source": in.source, "reason": in.reason,
	}
	if in.counted != nil {
		after["countedQty"] = in.counted.String()
	}
	if err := audit.Record(ctx, tx, in.caller, action, "item", in.itemID.String(), before, after); err != nil {
		return adjustResult{}, err
	}

	return adjustResult{id: id, systemQty: system, delta: delta, newQty: newQty}, nil
}

func writeAdjustErr(w http.ResponseWriter, err error) {
	var neg ledger.ErrNegativeBalance
	if errors.As(err, &neg) {
		httpapi.WriteError(w, http.StatusConflict,
			fmt.Sprintf("adjustment would drive stock below zero: current %s, delta %s", neg.Current, neg.Delta))
		return
	}
	httpapi.WriteError(w, http.StatusInternalServerError, "adjustment failed")
}

func ensureItem(ctx context.Context, tx pgx.Tx, itemID uuid.UUID) error {
	var ok bool
	if err := tx.QueryRow(ctx, `
		SELECT EXISTS (SELECT 1 FROM items WHERE tenant_id = current_tenant() AND id = $1)`,
		itemID).Scan(&ok); err != nil {
		return err
	}
	if !ok {
		return errors.New("item not found")
	}
	return nil
}

// listAdjustments is the Admin-facing history of manual adjustments and counts
// over a trailing window (default 30 days), newest first — the visible result
// of TC-STK-04 and the audit surface for TC-STK-11 counts.
func listAdjustments(d modules.Deps) http.HandlerFunc {
	type row struct {
		ID         uuid.UUID `json:"id"`
		ItemID     uuid.UUID `json:"itemId"`
		NameEn     string    `json:"nameEn"`
		Grade      string    `json:"grade"`
		Source     string    `json:"source"`
		SystemQty  string    `json:"systemQty"`
		CountedQty *string   `json:"countedQty"`
		Delta      string    `json:"delta"`
		Reason     string    `json:"reason"`
		By         *string   `json:"by"`
		At         time.Time `json:"at"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		days := 30
		if v := r.URL.Query().Get("days"); v != "" {
			if n := atoiDefault(v, 30); n > 0 && n <= 365 {
				days = n
			}
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "load failed")
			return
		}
		defer tx.Rollback(r.Context())
		rows, err := tx.Query(r.Context(), `
			SELECT sa.id, sa.item_id, i.name_en, sa.grade, sa.source,
			       trim_scale(sa.system_qty)::text,
			       trim_scale(sa.counted_qty)::text,
			       trim_scale(sa.delta)::text,
			       sa.reason, u.name, sa.created_at
			FROM stock_adjustments sa
			JOIN items i ON i.tenant_id = sa.tenant_id AND i.id = sa.item_id
			LEFT JOIN users u ON u.tenant_id = sa.tenant_id AND u.id = sa.created_by
			WHERE sa.tenant_id = current_tenant()
			  AND sa.created_at >= now() - make_interval(days => $1)
			ORDER BY sa.created_at DESC
			LIMIT 500`, days)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "load failed")
			return
		}
		defer rows.Close()
		out := []row{}
		for rows.Next() {
			var v row
			if err := rows.Scan(&v.ID, &v.ItemID, &v.NameEn, &v.Grade, &v.Source,
				&v.SystemQty, &v.CountedQty, &v.Delta, &v.Reason, &v.By, &v.At); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "load failed")
				return
			}
			out = append(out, v)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"adjustments": out})
	}
}

func atoiDefault(s string, def int) int {
	n := 0
	for _, c := range s {
		if c < '0' || c > '9' {
			return def
		}
		n = n*10 + int(c-'0')
	}
	return n
}
