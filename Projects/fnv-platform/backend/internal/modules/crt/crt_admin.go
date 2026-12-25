package crt

// The rest of M8: opening-balance seeding (FR-CRT-07), the damaged/lost crate
// adjustment (FR-CRT-09), and the FIFO ageing that feeds the dashboard
// (FR-CRT-06). All three sit on the same crate ledgers as the returns; they
// differ only in ref_type so the dashboard can report adjustments and openings
// apart from physical returns.

import (
	"context"
	"encoding/json"
	"errors"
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

// crateAccount resolves a scope+id+assetType to a ledger account. Vendors only
// hold crates; stores hold crates and insulated boxes.
func crateAccount(scope string, id uuid.UUID, assetType string) (ledger.Account, error) {
	switch scope {
	case "vendor":
		if assetType != "crate" {
			return ledger.Account{}, errors.New("vendors hold crates only")
		}
		return ledger.Account{Kind: ledger.CrateVendor, Key: id.String() + "/crate"}, nil
	case "store":
		if assetType != "crate" && assetType != "insulated_box" {
			return ledger.Account{}, errors.New("assetType must be crate or insulated_box")
		}
		return ledger.Account{Kind: ledger.CrateStore, Key: id.String() + "/" + assetType}, nil
	default:
		return ledger.Account{}, errors.New("scope must be vendor or store")
	}
}

// adjustCrate is the Admin-only damaged/lost/found adjustment (FR-CRT-09).
// damaged/lost write a container off the outstanding balance; found adds one
// back. The reason is mandatory and the action is audited; ref_type
// "crate_adjustment" keeps it distinct from physical returns on the dashboard.
func adjustCrate(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Scope      string    `json:"scope"`
			ID         uuid.UUID `json:"id"`
			AssetType  string    `json:"assetType"`
			AdjustType string    `json:"adjustType"`
			Count      int       `json:"count"`
			Reason     string    `json:"reason"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.ID == uuid.Nil || req.Count <= 0 {
			httpapi.WriteError(w, http.StatusBadRequest, "id and a positive count are required")
			return
		}
		reason := strings.TrimSpace(req.Reason)
		if reason == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "a reason is required")
			return
		}
		account, err := crateAccount(req.Scope, req.ID, req.AssetType)
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, err.Error())
			return
		}
		var sign int64
		switch req.AdjustType {
		case "damaged", "lost":
			sign = -1
		case "found":
			sign = 1
		default:
			httpapi.WriteError(w, http.StatusBadRequest, "adjustType must be damaged, lost, or found")
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "adjustment failed")
			return
		}
		defer tx.Rollback(ctx)

		err = ledger.Post(ctx, tx, ledger.Posting{
			Account: account,
			Delta:   dec.FromInt(int64(req.Count) * sign),
			RefType: "crate_adjustment", RefID: uuid.NewString(),
			Meta:      map[string]any{"adjustType": req.AdjustType, "reason": reason, "scope": req.Scope},
			CreatedBy: caller.UserID,
		})
		var neg ledger.ErrNegativeBalance
		if errors.As(err, &neg) {
			httpapi.WriteError(w, http.StatusConflict,
				"adjustment exceeds the outstanding "+req.AssetType+" balance of "+neg.Current.String())
			return
		}
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "adjustment failed")
			return
		}
		if err := audit.Record(ctx, tx, caller.UserID, "crate.adjusted", req.Scope, req.ID.String(),
			nil, map[string]any{"assetType": req.AssetType, "adjustType": req.AdjustType, "count": req.Count, "reason": reason}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "adjustment failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "adjustment failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{"ok": true})
	}
}

// openingBalances seeds crate/box balances at go-live (FR-CRT-07). Each entry
// posts once with ref_type "opening_balance"; re-seeding an account that
// already has an opening is rejected so a second run cannot double it. The
// batch is all-or-nothing.
func openingBalances(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Entries []struct {
				Scope     string    `json:"scope"`
				ID        uuid.UUID `json:"id"`
				AssetType string    `json:"assetType"`
				Count     int       `json:"count"`
			} `json:"entries"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || len(req.Entries) == 0 {
			httpapi.WriteError(w, http.StatusBadRequest, "entries are required")
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "opening seed failed")
			return
		}
		defer tx.Rollback(ctx)

		for _, e := range req.Entries {
			if e.ID == uuid.Nil || e.Count <= 0 {
				httpapi.WriteError(w, http.StatusBadRequest, "each entry needs an id and a positive count")
				return
			}
			account, err := crateAccount(e.Scope, e.ID, e.AssetType)
			if err != nil {
				httpapi.WriteError(w, http.StatusBadRequest, err.Error())
				return
			}
			var seeded bool
			if err := tx.QueryRow(ctx, `
				SELECT EXISTS (SELECT 1 FROM ledger_entries
				WHERE tenant_id = current_tenant() AND kind = $1 AND key = $2 AND ref_type = 'opening_balance')`,
				string(account.Kind), account.Key).Scan(&seeded); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "opening seed failed")
				return
			}
			if seeded {
				httpapi.WriteError(w, http.StatusConflict, "opening balance already set for "+e.Scope+" "+e.ID.String()+" "+e.AssetType)
				return
			}
			if err := ledger.Post(ctx, tx, ledger.Posting{
				Account: account,
				Delta:   dec.FromInt(int64(e.Count)),
				RefType: "opening_balance", RefID: e.ID.String(),
				CreatedBy: caller.UserID,
			}); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "opening seed failed")
				return
			}
		}
		if err := audit.Record(ctx, tx, caller.UserID, "crate.opening_seeded", "tenant", "opening",
			nil, map[string]any{"entries": len(req.Entries)}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "opening seed failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "opening seed failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{"seeded": len(req.Entries)})
	}
}

// agingByKey returns, per ledger key of the given crate kind, the age in whole
// days of the OLDEST still-outstanding container, computed FIFO: negatives
// (returns, damaged/lost adjustments) retire the oldest positives first, and
// the earliest surviving positive's timestamp sets the age. Keys whose balance
// is zero are absent.
func agingByKey(ctx context.Context, tx pgx.Tx, kind ledger.Kind) (map[string]int, error) {
	rows, err := tx.Query(ctx, `
		SELECT key, delta, ts FROM ledger_entries
		WHERE tenant_id = current_tenant() AND kind = $1
		ORDER BY key, ts`, string(kind))
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	type lot struct {
		when time.Time
		qty  dec.D
	}
	queues := map[string][]lot{}
	order := []string{}
	for rows.Next() {
		var key string
		var delta dec.D
		var when time.Time
		if err := rows.Scan(&key, &delta, &when); err != nil {
			return nil, err
		}
		if _, ok := queues[key]; !ok {
			order = append(order, key)
		}
		q := queues[key]
		if delta.IsPositive() {
			q = append(q, lot{when: when, qty: delta})
		} else if delta.IsNegative() {
			// Retire the oldest lots first.
			rem := delta.Neg()
			for len(q) > 0 && rem.IsPositive() {
				if q[0].qty.GreaterThan(rem) {
					q[0].qty = q[0].qty.Sub(rem)
					rem = dec.Zero
				} else {
					rem = rem.Sub(q[0].qty)
					q = q[1:]
				}
			}
		}
		queues[key] = q
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	out := map[string]int{}
	now := time.Now()
	for _, key := range order {
		q := queues[key]
		if len(q) == 0 {
			continue
		}
		out[key] = int(now.Sub(q[0].when).Hours() / 24)
	}
	return out, nil
}
