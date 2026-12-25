package httpapi

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// Admin withdrawal processing (X-Internal-Token, like the rest of /v1/admin).
//
// The payout itself happens OFF-platform (founder sends crypto manually); these
// endpoints are the ledger side: list what is owed, then mark paid (status
// only -- the coins were already held at request time) or reject (refund).

func adminWithdrawalJSON(w db.ListWithdrawalsAdminRow) map[string]any {
	out := map[string]any{
		"id":             w.ID,
		"user_id":        w.UserID,
		"display_name":   w.DisplayName,
		"amount_coins":   w.AmountCoins,
		"amount_inr":     w.AmountCoins / 2, // 2 coins = 1 INR, display hint
		"crypto_address": w.CryptoAddress,
		"crypto_network": w.CryptoNetwork,
		"status":         w.Status,
		"created_at":     w.CreatedAt.Format(time.RFC3339),
		// Payout-operator signals: a negative balance means a refund clawback
		// landed — reject, don't pay.
		"wallet_balance":      w.WalletBalance,
		"wallet_total_earned": w.WalletTotalEarned,
	}
	if w.Email != nil {
		out["email"] = *w.Email
	}
	if w.Phone != nil {
		out["phone"] = *w.Phone
	}
	if w.AdminNote != nil {
		out["admin_note"] = *w.AdminNote
	}
	if w.DecidedAt != nil {
		out["decided_at"] = w.DecidedAt.Format(time.RFC3339)
	}
	return out
}

func (d *Deps) handleAdminListWithdrawals(w http.ResponseWriter, r *http.Request) {
	status := strings.TrimSpace(r.URL.Query().Get("status"))
	switch status {
	case "", "pending", "paid", "rejected":
	default:
		writeErr(w, http.StatusBadRequest, "invalid_request", "status must be pending, paid or rejected")
		return
	}
	rows, err := d.St.Q.ListWithdrawalsAdmin(r.Context(), status)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not read withdrawals")
		return
	}
	out := make([]map[string]any, 0, len(rows))
	for _, row := range rows {
		out = append(out, adminWithdrawalJSON(row))
	}
	writeJSON(w, http.StatusOK, map[string]any{"withdrawals": out})
}

var (
	errNotPending     = errors.New("withdrawal is not pending")
	errWalletNegative = errors.New("wallet balance is negative")
)

// handleAdminMarkWithdrawalPaid flips status only: the coins were held when the
// request was created, so no wallet mutation happens here.
func (d *Deps) handleAdminMarkWithdrawalPaid(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_request", "bad withdrawal id")
		return
	}
	var body struct {
		Note string `json:"note"` // e.g. the payout tx hash
	}
	_ = readJSONOptional(r, &body)

	ctx := r.Context()
	var uid uuid.UUID
	var amount int64
	err = d.St.WithTx(ctx, func(q *db.Queries) error {
		wd, err := q.GetWithdrawalForUpdate(ctx, id)
		if err != nil {
			return err
		}
		if wd.Status != "pending" {
			return errNotPending
		}
		uid, amount = wd.UserID, wd.AmountCoins
		// A negative balance means a refund clawback landed after this request
		// was held: paying it out now is the double-dip. Reject instead.
		if err := q.EnsureWallet(ctx, uid); err != nil {
			return err
		}
		wlt, err := q.LockWallet(ctx, uid)
		if err != nil {
			return err
		}
		if wlt.Balance < 0 {
			return errWalletNegative
		}
		var note *string
		if s := strings.TrimSpace(body.Note); s != "" {
			note = &s
		}
		return q.SetWithdrawalStatus(ctx, db.SetWithdrawalStatusParams{ID: id, Status: "paid", AdminNote: note})
	})
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		writeErr(w, http.StatusNotFound, "not_found", "withdrawal not found")
		return
	case errors.Is(err, errNotPending):
		writeErr(w, http.StatusConflict, "not_pending", "withdrawal already decided")
		return
	case errors.Is(err, errWalletNegative):
		writeErr(w, http.StatusConflict, "wallet_negative",
			"user balance is negative (a coin purchase was refunded) — reject this withdrawal instead of paying it")
		return
	case err != nil:
		writeErr(w, http.StatusInternalServerError, "db_error", "could not update withdrawal")
		return
	}
	d.Log.Warn("admin paid withdrawal", "withdrawal", id, "user", uid, "coins", amount, "actor", adminActor(r))
	d.notify(ctx, uid, "market", "Withdrawal sent",
		"Your withdrawal has been paid out to your crypto wallet", "/wallet")
	w.WriteHeader(http.StatusNoContent)
}

// handleAdminRejectWithdrawal refunds the held coins.
func (d *Deps) handleAdminRejectWithdrawal(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_request", "bad withdrawal id")
		return
	}
	var body struct {
		Note string `json:"note"`
	}
	_ = readJSONOptional(r, &body)

	ctx := r.Context()
	var uid uuid.UUID
	var amount int64
	err = d.St.WithTx(ctx, func(q *db.Queries) error {
		wd, err := q.GetWithdrawalForUpdate(ctx, id)
		if err != nil {
			return err
		}
		if wd.Status != "pending" {
			return errNotPending
		}
		uid, amount = wd.UserID, wd.AmountCoins
		var note *string
		if s := strings.TrimSpace(body.Note); s != "" {
			note = &s
		}
		if err := q.SetWithdrawalStatus(ctx, db.SetWithdrawalStatusParams{ID: id, Status: "rejected", AdminNote: note}); err != nil {
			return err
		}
		if err := q.EnsureWallet(ctx, uid); err != nil {
			return err
		}
		if _, err := q.LockWallet(ctx, uid); err != nil {
			return err
		}
		if _, err := q.AdjustWalletBalance(ctx, db.AdjustWalletBalanceParams{UserID: uid, Balance: amount}); err != nil {
			return err
		}
		_, err = q.InsertCoinLedger(ctx, db.InsertCoinLedgerParams{
			Bucket: "real",
			UserID: uid, Delta: amount, Kind: "withdrawal_rejected", RefID: &id,
		})
		return err
	})
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		writeErr(w, http.StatusNotFound, "not_found", "withdrawal not found")
		return
	case errors.Is(err, errNotPending):
		writeErr(w, http.StatusConflict, "not_pending", "withdrawal already decided")
		return
	case err != nil:
		writeErr(w, http.StatusInternalServerError, "db_error", "could not reject withdrawal")
		return
	}
	d.Log.Warn("admin rejected withdrawal", "withdrawal", id, "user", uid, "coins", amount, "actor", adminActor(r))
	d.notify(ctx, uid, "market", "Withdrawal returned",
		"Your withdrawal was not processed; the coins are back in your wallet", "/wallet")
	w.WriteHeader(http.StatusNoContent)
}

// readJSONOptional decodes a body when present; an empty body is fine.
func readJSONOptional(r *http.Request, dst any) error {
	if r.Body == nil || r.ContentLength == 0 {
		return nil
	}
	return json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(dst)
}
