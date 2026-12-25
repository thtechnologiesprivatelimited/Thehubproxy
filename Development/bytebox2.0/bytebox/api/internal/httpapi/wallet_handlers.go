package httpapi

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/netsphereofficial-jpg/bytebox-api/internal/revenuecat"
	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// ByteCoin wallet.
//
// Credit authority is the RevenueCat webhook (applyCoinEvent), exactly like the
// 0046 subscription rail: the client NEVER tells the server it bought coins, it
// just polls GET /v1/wallet until the webhook lands. Every balance mutation
// writes a coin_ledger row in the same transaction, so
// SUM(coin_ledger.delta) == wallets.balance holds for every user at all times.

// minWithdrawalCoins = 1000 coins = Rs 500 at the fixed 2 coins/INR rate.
const minWithdrawalCoins = 1000

// coinPackPriceINR is the server-truth catalog price (paise, the plans.price_inr
// convention) for each sellable pack. Display-only: Play is the charge
// authority and the app shows the store price.
var coinPackPriceINR = map[string]int64{
	"bytebox_coins_100":  50_00,
	"bytebox_coins_200":  100_00,
	"bytebox_coins_500":  250_00,
	"bytebox_coins_1000": 500_00,
}

var allowedWithdrawalNetworks = map[string]bool{
	"USDT-TRC20": true,
	"USDT-ERC20": true,
	"USDT-BEP20": true,
}

// marketFlags reads the kill-switches. Any DB error reads as (false, false):
// the marketplace fails CLOSED, unlike ads which fail open by design.
func (d *Deps) marketFlags(ctx context.Context) (market, coins bool) {
	_ = d.St.Pool.QueryRow(ctx,
		`SELECT market_enabled, coins_enabled FROM ads_config WHERE id = 1`,
	).Scan(&market, &coins)
	coins = coins && d.RC.Configured() && d.RCWebhookToken != ""
	return market, coins
}

// applyCoinEvent applies one coin-pack webhook event to the buyer's wallet.
// Runs inside handleRevenueCatWebhook's claim/mark-processed envelope: return
// an error to leave the delivery unprocessed so RevenueCat retries.
//
// The coin_pack_events 'purchase' row is the ORACLE for everything that comes
// after it: a clawback (or a refund reversal) debits/re-credits the RECORDED
// user and coins, never what the later event claims — a refund arriving with
// no recorded purchase moves nothing, and a purchase arriving after its own
// refund credits nothing.
func (d *Deps) applyCoinEvent(ctx context.Context, ev revenuecat.Event, act revenuecat.CoinAction) (string, error) {
	txid := ev.TxID()
	if txid == "" {
		// No transaction id AND no event id: a claim on "" would collide
		// globally across users. The delivery-level webhook_events hash claim
		// already dedupes it; nothing safe can be granted from it.
		d.Log.Error("revenuecat coins: event with no id at all — ignored",
			"type", ev.Type, "product", ev.ProductID, "user", ev.AppUserID)
		return "ignored", nil
	}

	var notifyUID uuid.UUID
	var notifyCredit, notifyClawback int64
	var inviterNotifyID *uuid.UUID
	var inviterNotifyCoins int64
	out := ""
	err := d.St.WithTx(ctx, func(q *db.Queries) error {
		switch act {
		case revenuecat.CoinCredit:
			return d.applyCoinCredit(ctx, q, ev, txid, &out, &notifyUID, &notifyCredit,
				&inviterNotifyID, &inviterNotifyCoins)
		case revenuecat.CoinClawback:
			return d.applyCoinClawback(ctx, q, ev, txid, &out, &notifyUID, &notifyClawback)
		case revenuecat.CoinRefundReversed:
			return d.applyCoinRefundReversal(ctx, q, txid, &out, &notifyUID, &notifyCredit)
		}
		out = "ignored"
		return nil
	})
	if err != nil {
		return "", err
	}
	if notifyCredit > 0 {
		d.notify(ctx, notifyUID, "market", "Coins added",
			strconv.FormatInt(notifyCredit, 10)+" ByteCoins are in your wallet", "/wallet")
	}
	if notifyClawback > 0 {
		d.notify(ctx, notifyUID, "market", "Coins removed",
			"A coin purchase was refunded, so "+strconv.FormatInt(notifyClawback, 10)+" ByteCoins were removed", "/wallet")
	}
	if inviterNotifyID != nil && inviterNotifyCoins > 0 {
		d.notify(ctx, *inviterNotifyID, "market", "Referral bonus",
			"Your invite made their first purchase — +"+strconv.FormatInt(inviterNotifyCoins, 10)+" ByteCoins", "/earn/refer")
	}
	return out, nil
}

func (d *Deps) applyCoinCredit(ctx context.Context, q *db.Queries, ev revenuecat.Event, txid string,
	out *string, notifyUID *uuid.UUID, notifyCredit *int64,
	inviterNotifyID **uuid.UUID, inviterNotifyCoins *int64) error {
	uid, err := uuid.Parse(ev.AppUserID)
	if err != nil {
		// Anonymous RevenueCat customer -- the loud ERROR already fired in
		// handleRevenueCatWebhook. Ack: a retry cannot conjure an account.
		d.Log.Warn("revenuecat coins: non-uuid app_user_id", "app_user_id", ev.AppUserID)
		*out = "ignored"
		return nil
	}
	buyer, err := q.GetUserByID(ctx, uid)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			d.Log.Error("revenuecat coins: purchase for unknown user — money taken, nothing granted",
				"user", uid, "event", ev.ID, "product", ev.ProductID)
			*out = "ignored"
			return nil
		}
		return err
	}
	coins := revenuecat.CoinsFor(ev.ProductID)
	claimed, err := q.CoinPackClaim(ctx, db.CoinPackClaimParams{
		TransactionID: txid, Kind: "purchase", UserID: uid,
		ProductID: revenuecat.BaseProductID(ev.ProductID), Coins: coins,
		Environment: strings.ToUpper(ev.Environment),
	})
	if err != nil {
		return err
	}
	if claimed == 0 {
		// Already applied (restore replay / duplicate under a new event id).
		*out = "duplicate_transaction"
		return nil
	}
	// Out-of-order guard: if this transaction's REFUND already landed, the
	// money went back to the buyer — recording the claim above is enough.
	if _, err := q.GetCoinPackEvent(ctx, db.GetCoinPackEventParams{TransactionID: txid, Kind: "refund"}); err == nil {
		d.Log.Warn("revenuecat coins: purchase arrived after its refund — not credited", "tx", txid)
		*out = "purchase_after_refund"
		return nil
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return err
	}

	// Lock buyer + (when earn is live) the buyer's inviter, ascending-UUID —
	// the same global order every other money tx uses.
	ecfg := d.earnConfig(ctx)
	var inviterID *uuid.UUID
	if ecfg.Enabled && buyer.ReferredBy != nil && *buyer.ReferredBy != uid {
		inviterID = buyer.ReferredBy
	}
	locks := []uuid.UUID{uid}
	if inviterID != nil {
		locks = append(locks, *inviterID)
		if bytes.Compare(locks[1][:], locks[0][:]) < 0 {
			locks[0], locks[1] = locks[1], locks[0]
		}
	}
	for _, p := range locks {
		if err := q.EnsureWallet(ctx, p); err != nil {
			return err
		}
		if _, err := q.LockWallet(ctx, p); err != nil {
			return err
		}
	}

	// AdjustWalletBalance, NOT CreditWallet: total_earned is the marketplace
	// earnings counter (and the withdrawal cap) — bought coins must not
	// inflate it.
	if _, err := q.AdjustWalletBalance(ctx, db.AdjustWalletBalanceParams{UserID: uid, Balance: coins}); err != nil {
		return err
	}
	extID := txid
	var note *string
	if ev.Sandbox() {
		s := "sandbox"
		note = &s
	}
	if _, err := q.InsertCoinLedger(ctx, db.InsertCoinLedgerParams{
		Bucket: "real",
		UserID: uid, Delta: coins, Kind: "pack_purchase", ExternalID: &extID, Note: note,
	}); err != nil {
		return err
	}

	if inviterID != nil {
		// Pack commission: a BONUS-bucket thank-you (a % of the pack), plus the
		// one-time first-purchase bonus. Idempotent via the pack claim above.
		if ecfg.PackCommissionPct > 0 {
			com := coins * ecfg.PackCommissionPct / 100
			if com > 0 {
				if _, err := q.AdjustWalletBonus(ctx, db.AdjustWalletBonusParams{UserID: *inviterID, BonusBalance: com}); err != nil {
					return err
				}
				if _, err := q.InsertCoinLedger(ctx, db.InsertCoinLedgerParams{
					Bucket: "bonus",
					UserID: *inviterID, Delta: com, Kind: "referral_commission", ExternalID: &extID,
				}); err != nil {
					return err
				}
			}
		}
		granted, err := maybeGrantInviterFirstPurchase(ctx, q, ecfg, uid, *inviterID)
		if err != nil {
			return err
		}
		if granted > 0 {
			*inviterNotifyID, *inviterNotifyCoins = inviterID, granted
		}
	}

	*out, *notifyUID, *notifyCredit = "coins_credited", uid, coins
	return nil
}

func (d *Deps) applyCoinClawback(ctx context.Context, q *db.Queries, ev revenuecat.Event, txid string,
	out *string, notifyUID *uuid.UUID, notifyClawback *int64) error {
	// The recorded purchase decides who is debited and by how much. Without
	// one, nothing moves: debiting from the refund event's own fields would
	// let a mis-addressed (or never-credited) refund take coins from a wallet
	// that never received them.
	purchase, err := q.GetCoinPackEvent(ctx, db.GetCoinPackEventParams{TransactionID: txid, Kind: "purchase"})
	if err != nil {
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		// No recorded purchase. If the event's user parses to a real account,
		// record the refund claim (coins move NOWHERE) so a late-arriving
		// purchase event for this transaction is refused credit. Otherwise
		// just ack — an anonymous purchase could never have credited either.
		if uid, perr := uuid.Parse(ev.AppUserID); perr == nil {
			if _, uerr := q.GetUserByID(ctx, uid); uerr == nil {
				if _, cerr := q.CoinPackClaim(ctx, db.CoinPackClaimParams{
					TransactionID: txid, Kind: "refund", UserID: uid,
					ProductID: revenuecat.BaseProductID(ev.ProductID),
					Coins:     0, Environment: strings.ToUpper(ev.Environment),
				}); cerr != nil {
					return cerr
				}
			}
		}
		d.Log.Warn("revenuecat coins: refund with no recorded purchase — nothing to claw back", "tx", txid)
		*out = "refund_without_purchase"
		return nil
	}
	claimed, err := q.CoinPackClaim(ctx, db.CoinPackClaimParams{
		TransactionID: txid, Kind: "refund",
		UserID:    purchase.UserID,
		ProductID: purchase.ProductID, Coins: purchase.Coins,
	})
	if err != nil {
		return err
	}
	if claimed == 0 {
		*out = "duplicate_transaction"
		return nil
	}
	uid, coins := purchase.UserID, purchase.Coins
	if err := q.EnsureWallet(ctx, uid); err != nil {
		return err
	}
	if _, err := q.LockWallet(ctx, uid); err != nil {
		return err
	}
	// May drive the balance negative; spending paths check balance under the
	// lock, so the debt blocks spending until repaid.
	wlt, err := q.AdjustWalletBalance(ctx, db.AdjustWalletBalanceParams{UserID: uid, Balance: -coins})
	if err != nil {
		return err
	}
	extID := txid
	if _, err := q.InsertCoinLedger(ctx, db.InsertCoinLedgerParams{
		Bucket: "real",
		UserID: uid, Delta: -coins, Kind: "pack_refund", ExternalID: &extID,
	}); err != nil {
		return err
	}
	// Take back the referral commission this pack paid out — otherwise
	// buy/refund cycling mints bonus coins for the inviter for free.
	if err := d.reverseCommissionForTx(ctx, q, txid); err != nil {
		return err
	}

	// THE REFUND CASCADE. A negative balance here means the refunded coins were
	// already spent — the money left this wallet and landed in sellers'
	// (withdrawable) earnings. Recovering it is what stops two colluding
	// accounts from turning a fully-refunded Play purchase into real USDT.
	if wlt.Balance < 0 {
		recovered, err := d.reverseSalesFundedBy(ctx, q, uid, -wlt.Balance)
		if err != nil {
			return err
		}
		if recovered > 0 {
			wlt, err = q.AdjustWalletBalance(ctx, db.AdjustWalletBalanceParams{UserID: uid, Balance: recovered})
			if err != nil {
				return err
			}
			if _, err := q.InsertCoinLedger(ctx, db.InsertCoinLedgerParams{
				Bucket: "real", UserID: uid, Delta: recovered, Kind: "purchase_reversed", ExternalID: &extID,
			}); err != nil {
				return err
			}
		}
	}

	// The double-dip escape: coins already HELD by a pending withdrawal sit
	// outside balance, so a refund could be cashed out anyway. Pull every
	// pending payout back until the debt is covered.
	if wlt.Balance < 0 {
		pending, err := q.ListPendingWithdrawalsForUpdate(ctx, uid)
		if err != nil {
			return err
		}
		for _, wd := range pending {
			if wlt.Balance >= 0 {
				break
			}
			note := "auto-returned: a coin purchase was refunded"
			if err := q.SetWithdrawalStatus(ctx, db.SetWithdrawalStatusParams{ID: wd.ID, Status: "rejected", AdminNote: &note}); err != nil {
				return err
			}
			wlt, err = q.AdjustWalletBalance(ctx, db.AdjustWalletBalanceParams{UserID: uid, Balance: wd.AmountCoins})
			if err != nil {
				return err
			}
			wdID := wd.ID
			if _, err := q.InsertCoinLedger(ctx, db.InsertCoinLedgerParams{
				Bucket: "real",
				UserID: uid, Delta: wd.AmountCoins, Kind: "withdrawal_rejected", RefID: &wdID,
			}); err != nil {
				return err
			}
			d.Log.Warn("clawback auto-returned a pending withdrawal", "withdrawal", wd.ID, "user", uid, "coins", wd.AmountCoins)
		}
	}
	*out, *notifyUID, *notifyClawback = "coins_clawed_back", uid, coins
	return nil
}

// reverseSalesFundedBy recovers up to [debt] coins from the sellers this buyer
// paid, newest purchase first, and returns how much it recovered.
//
// Accounting: for each order we unwind the seller's REAL credit and hand the
// buyer back the same amount, so the coins are destroyed at the seller rather
// than left as an uncollectable debt on the buyer. The platform's own fee on
// that order is simply written off — it was never real revenue once the
// underlying payment was refunded.
//
// A seller left negative by this has their pending withdrawals pulled back
// too, so recovered money cannot walk out of an in-flight payout.
func (d *Deps) reverseSalesFundedBy(ctx context.Context, q *db.Queries, buyerID uuid.UUID, debt int64) (int64, error) {
	if debt <= 0 {
		return 0, nil
	}
	orders, err := q.ListBuyerOrdersForReversal(ctx, buyerID)
	if err != nil {
		return 0, err
	}
	var recovered int64
	for _, o := range orders {
		if debt <= 0 {
			break
		}
		// Only the REAL share of a sale is recoverable value; a bonus-funded
		// sale never created withdrawable money in the first place.
		realShare := o.SellerCoins
		if o.PriceCoins > 0 {
			realShare = o.SellerCoins * (o.PriceCoins - o.BonusCoinsUsed) / o.PriceCoins
		}
		available := realShare - o.SellerReversedCoins
		if available <= 0 {
			continue
		}
		take := min(available, debt)
		if err := q.EnsureWallet(ctx, o.SellerID); err != nil {
			return 0, err
		}
		sw, err := q.LockWallet(ctx, o.SellerID)
		if err != nil {
			return 0, err
		}
		// Debit balance AND total_earned: the sale must stop counting towards
		// the withdrawal earned-cap, or the money is still cashable.
		if _, err := q.ReverseSaleEarnings(ctx, db.ReverseSaleEarningsParams{
			UserID: o.SellerID, Balance: take,
		}); err != nil {
			return 0, err
		}
		orderID := o.ID
		if _, err := q.InsertCoinLedger(ctx, db.InsertCoinLedgerParams{
			Bucket: "real", UserID: o.SellerID, Delta: -take, Kind: "sale_reversed", RefID: &orderID,
		}); err != nil {
			return 0, err
		}
		if err := q.AddOrderReversedCoins(ctx, db.AddOrderReversedCoinsParams{
			ID: o.ID, SellerReversedCoins: take,
		}); err != nil {
			return 0, err
		}
		d.Log.Warn("refund cascade reversed a sale",
			"order", o.ID, "seller", o.SellerID, "coins", take, "buyer", buyerID)

		// If that pushed the seller negative, claw their pending payouts back.
		if sw.Balance-take < 0 {
			pending, err := q.ListPendingWithdrawalsForUpdate(ctx, o.SellerID)
			if err != nil {
				return 0, err
			}
			bal := sw.Balance - take
			for _, wd := range pending {
				if bal >= 0 {
					break
				}
				note := "auto-returned: a purchase that funded these earnings was refunded"
				if err := q.SetWithdrawalStatus(ctx, db.SetWithdrawalStatusParams{
					ID: wd.ID, Status: "rejected", AdminNote: &note,
				}); err != nil {
					return 0, err
				}
				if _, err := q.AdjustWalletBalance(ctx, db.AdjustWalletBalanceParams{
					UserID: o.SellerID, Balance: wd.AmountCoins,
				}); err != nil {
					return 0, err
				}
				wdID := wd.ID
				if _, err := q.InsertCoinLedger(ctx, db.InsertCoinLedgerParams{
					Bucket: "real", UserID: o.SellerID, Delta: wd.AmountCoins,
					Kind: "withdrawal_rejected", RefID: &wdID,
				}); err != nil {
					return 0, err
				}
				bal += wd.AmountCoins
			}
		}
		recovered += take
		debt -= take
	}
	return recovered, nil
}

// reverseCommissionForTx takes back referral commission paid for one store
// transaction. Without it, an invited account can buy and refund a pack in a
// loop and mint the inviter 5% of it every time, for free.
func (d *Deps) reverseCommissionForTx(ctx context.Context, q *db.Queries, txid string) error {
	rows, err := q.GetCommissionLedgerForTx(ctx, &txid)
	if err != nil {
		return err
	}
	for _, row := range rows {
		if err := q.EnsureWallet(ctx, row.UserID); err != nil {
			return err
		}
		if _, err := q.LockWallet(ctx, row.UserID); err != nil {
			return err
		}
		// Pack commission is always bonus-bucket (see applyCoinCredit).
		if _, err := q.AdjustWalletBonus(ctx, db.AdjustWalletBonusParams{
			UserID: row.UserID, BonusBalance: -row.Delta,
		}); err != nil {
			return err
		}
		ext := txid
		if _, err := q.InsertCoinLedger(ctx, db.InsertCoinLedgerParams{
			Bucket: "bonus", UserID: row.UserID, Delta: -row.Delta,
			Kind: "commission_reversed", ExternalID: &ext,
		}); err != nil {
			return err
		}
		d.Log.Warn("refund reversed referral commission", "user", row.UserID, "coins", row.Delta, "tx", txid)
	}
	return nil
}

func (d *Deps) applyCoinRefundReversal(ctx context.Context, q *db.Queries, txid string,
	out *string, notifyUID *uuid.UUID, notifyCredit *int64) error {
	// Only meaningful when we actually clawed back: purchase AND refund rows
	// must both exist.
	purchase, err := q.GetCoinPackEvent(ctx, db.GetCoinPackEventParams{TransactionID: txid, Kind: "purchase"})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			*out = "ignored"
			return nil
		}
		return err
	}
	if _, err := q.GetCoinPackEvent(ctx, db.GetCoinPackEventParams{TransactionID: txid, Kind: "refund"}); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			*out = "ignored"
			return nil
		}
		return err
	}
	claimed, err := q.CoinPackClaim(ctx, db.CoinPackClaimParams{
		TransactionID: txid, Kind: "refund_reversed", UserID: purchase.UserID,
		ProductID: purchase.ProductID, Coins: purchase.Coins,
	})
	if err != nil {
		return err
	}
	if claimed == 0 {
		*out = "duplicate_transaction"
		return nil
	}
	if err := q.EnsureWallet(ctx, purchase.UserID); err != nil {
		return err
	}
	if _, err := q.LockWallet(ctx, purchase.UserID); err != nil {
		return err
	}
	if _, err := q.AdjustWalletBalance(ctx, db.AdjustWalletBalanceParams{UserID: purchase.UserID, Balance: purchase.Coins}); err != nil {
		return err
	}
	extID := txid
	note := "refund reversed"
	if _, err := q.InsertCoinLedger(ctx, db.InsertCoinLedgerParams{
		Bucket: "real",
		UserID: purchase.UserID, Delta: purchase.Coins, Kind: "pack_purchase", ExternalID: &extID, Note: &note,
	}); err != nil {
		return err
	}
	*out, *notifyUID, *notifyCredit = "refund_reversed", purchase.UserID, purchase.Coins
	return nil
}

// handleGetWallet returns the caller's balance snapshot. Read-only: the wallet
// row is created lazily by the first credit/spend, so absence just means zero.
func (d *Deps) handleGetWallet(w http.ResponseWriter, r *http.Request) {
	uid, ok := userID(r)
	if !ok {
		writeErr(w, http.StatusUnauthorized, "unauthorized", "sign in")
		return
	}
	ctx := r.Context()
	var balance, bonus, earned, spent int64
	if wlt, err := d.St.Q.GetWallet(ctx, uid); err == nil {
		balance, bonus, earned, spent = wlt.Balance, wlt.BonusBalance, wlt.TotalEarned, wlt.TotalSpent
	} else if !errors.Is(err, pgx.ErrNoRows) {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not read wallet")
		return
	}
	pending, err := d.St.Q.PendingWithdrawalAmount(ctx, uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not read withdrawals")
		return
	}
	withdrawn, err := d.St.Q.WithdrawnTotal(ctx, uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not read withdrawals")
		return
	}
	// Only earnings cash out; purchased coins are spend-only.
	withdrawable := min(balance, earned-withdrawn)
	if withdrawable < 0 {
		withdrawable = 0
	}
	spendable := balance + bonus
	if balance < 0 {
		spendable = 0 // clawback debt blocks all spending until repaid
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"balance":                  balance,
		"bonus_balance":            bonus,
		"spendable_coins":          spendable,
		"total_earned":             earned,
		"total_spent":              spent,
		"pending_withdrawal_coins": pending,
		"withdrawable_coins":       withdrawable,
		"min_withdrawal_coins":     minWithdrawalCoins,
		"coins_per_inr":            2,
		"can_withdraw":             withdrawable >= minWithdrawalCoins,
	})
}

func (d *Deps) handleWalletLedger(w http.ResponseWriter, r *http.Request) {
	uid, ok := userID(r)
	if !ok {
		writeErr(w, http.StatusUnauthorized, "unauthorized", "sign in")
		return
	}
	var before *int64
	if s := r.URL.Query().Get("before"); s != "" {
		if v, err := strconv.ParseInt(s, 10, 64); err == nil {
			before = &v
		}
	}
	limit := int32(50)
	if s := r.URL.Query().Get("limit"); s != "" {
		if v, err := strconv.Atoi(s); err == nil && v > 0 && v <= 100 {
			limit = int32(v)
		}
	}
	rows, err := d.St.Q.ListCoinLedger(r.Context(), db.ListCoinLedgerParams{
		UserID: uid, Before: before, PageSize: limit,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not read ledger")
		return
	}
	out := make([]map[string]any, 0, len(rows))
	for _, e := range rows {
		out = append(out, map[string]any{
			"id":         e.ID,
			"delta":      e.Delta,
			"kind":       e.Kind,
			"created_at": e.CreatedAt.Format(time.RFC3339),
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"entries": out})
}

// handleCoinPacks is the server-truth pack catalog: which SKUs the app should
// offer. Prices are display hints; Play is the charge authority.
func (d *Deps) handleCoinPacks(w http.ResponseWriter, r *http.Request) {
	_, coins := d.marketFlags(r.Context())
	if !coins {
		writeErr(w, http.StatusServiceUnavailable, "coins_disabled", "coin purchases are not available right now")
		return
	}
	packs := make([]map[string]any, 0, 4)
	for _, id := range revenuecat.CoinPackIDs() {
		packs = append(packs, map[string]any{
			"product_id": id,
			"coins":      revenuecat.CoinsFor(id),
			"price_inr":  coinPackPriceINR[id],
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"packs": packs})
}

func withdrawalJSON(wd db.Withdrawal) map[string]any {
	out := map[string]any{
		"id":             wd.ID,
		"amount_coins":   wd.AmountCoins,
		"crypto_address": wd.CryptoAddress,
		"crypto_network": wd.CryptoNetwork,
		"status":         wd.Status,
		"created_at":     wd.CreatedAt.Format(time.RFC3339),
	}
	if wd.AdminNote != nil {
		out["admin_note"] = *wd.AdminNote
	}
	if wd.DecidedAt != nil {
		out["decided_at"] = wd.DecidedAt.Format(time.RFC3339)
	}
	return out
}

// handleCreateWithdrawal holds the coins immediately (ledger withdrawal_hold)
// so a pending payout cannot be double-spent while admin processes it.
func (d *Deps) handleCreateWithdrawal(w http.ResponseWriter, r *http.Request) {
	uid, ok := userID(r)
	if !ok {
		writeErr(w, http.StatusUnauthorized, "unauthorized", "sign in")
		return
	}
	_, coins := d.marketFlags(r.Context())
	if !coins {
		writeErr(w, http.StatusServiceUnavailable, "coins_disabled", "withdrawals are not available right now")
		return
	}
	var body struct {
		AmountCoins   int64  `json:"amount_coins"`
		CryptoAddress string `json:"crypto_address"`
		CryptoNetwork string `json:"crypto_network"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	body.CryptoAddress = strings.TrimSpace(body.CryptoAddress)
	body.CryptoNetwork = strings.TrimSpace(body.CryptoNetwork)
	if body.AmountCoins < minWithdrawalCoins {
		writeErr(w, http.StatusBadRequest, "below_minimum", "minimum withdrawal is 1000 coins")
		return
	}
	if l := len(body.CryptoAddress); l < 10 || l > 128 {
		writeErr(w, http.StatusBadRequest, "invalid_address", "wallet address looks wrong")
		return
	}
	if !allowedWithdrawalNetworks[body.CryptoNetwork] {
		writeErr(w, http.StatusBadRequest, "invalid_network", "unsupported network")
		return
	}

	created, err := d.createWithdrawal(r.Context(), uid, body.AmountCoins, body.CryptoAddress, body.CryptoNetwork)
	switch {
	case errors.Is(err, errInsufficientCoins):
		writeErr(w, http.StatusPaymentRequired, "insufficient_coins", "not enough coins to withdraw")
		return
	case errors.Is(err, errExceedsEarnings):
		writeErr(w, http.StatusConflict, "exceeds_earnings",
			"only coins earned from sales can be withdrawn; purchased coins are spendable in stores")
		return
	case errors.Is(err, errWithdrawalPending):
		writeErr(w, http.StatusConflict, "withdrawal_pending", "you already have a withdrawal being processed")
		return
	case err != nil:
		d.Log.Error("withdrawal create failed", "err", err, "user", uid)
		writeErr(w, http.StatusInternalServerError, "db_error", "could not create withdrawal")
		return
	}
	writeJSON(w, http.StatusCreated, withdrawalJSON(created))
}

// createWithdrawal holds the coins under the wallet lock. Extracted from the
// handler so the integration suite exercises this exact transaction.
func (d *Deps) createWithdrawal(ctx context.Context, uid uuid.UUID, amount int64, address, network string) (db.Withdrawal, error) {
	var created db.Withdrawal
	err := d.St.WithTx(ctx, func(q *db.Queries) error {
		if err := q.EnsureWallet(ctx, uid); err != nil {
			return err
		}
		wlt, err := q.LockWallet(ctx, uid)
		if err != nil {
			return err
		}
		if wlt.Balance < amount {
			return errInsufficientCoins
		}
		// THE EARNED CAP: only marketplace earnings are withdrawable.
		// total_earned counts item_sale credits exclusively (pack purchases go
		// through AdjustWalletBalance), so bought coins are spend-only — a
		// card-to-crypto pass-through would otherwise eat Play's commission on
		// every cycle and turn refund fraud into free USDT.
		withdrawn, err := q.WithdrawnTotal(ctx, uid)
		if err != nil {
			return err
		}
		if amount > wlt.TotalEarned-withdrawn {
			return errExceedsEarnings
		}
		// One pending request at a time, checked under the wallet lock (a
		// partial unique index would hit the 42P10 ON CONFLICT trap).
		pending, err := q.CountPendingWithdrawals(ctx, uid)
		if err != nil {
			return err
		}
		if pending > 0 {
			return errWithdrawalPending
		}
		created, err = q.CreateWithdrawal(ctx, db.CreateWithdrawalParams{
			UserID: uid, AmountCoins: amount,
			CryptoAddress: address, CryptoNetwork: network,
		})
		if err != nil {
			return err
		}
		if _, err := q.AdjustWalletBalance(ctx, db.AdjustWalletBalanceParams{UserID: uid, Balance: -amount}); err != nil {
			return err
		}
		_, err = q.InsertCoinLedger(ctx, db.InsertCoinLedgerParams{
			Bucket: "real",
			UserID: uid, Delta: -amount, Kind: "withdrawal_hold", RefID: &created.ID,
		})
		return err
	})
	return created, err
}

func (d *Deps) handleListWithdrawals(w http.ResponseWriter, r *http.Request) {
	uid, ok := userID(r)
	if !ok {
		writeErr(w, http.StatusUnauthorized, "unauthorized", "sign in")
		return
	}
	rows, err := d.St.Q.ListWithdrawalsByUser(r.Context(), uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not read withdrawals")
		return
	}
	out := make([]map[string]any, 0, len(rows))
	for _, wd := range rows {
		out = append(out, withdrawalJSON(wd))
	}
	writeJSON(w, http.StatusOK, map[string]any{"withdrawals": out})
}

var (
	errInsufficientCoins = errors.New("insufficient coins")
	errWithdrawalPending = errors.New("withdrawal already pending")
	errExceedsEarnings   = errors.New("amount exceeds withdrawable earnings")
)
