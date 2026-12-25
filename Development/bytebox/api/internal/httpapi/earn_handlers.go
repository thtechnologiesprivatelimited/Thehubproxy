package httpapi

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// Watch & Earn + Refer & Earn.
//
// Every coin minted here lands in the BONUS bucket: spendable in any store,
// never withdrawable. The one exception is referral COMMISSION on marketplace
// purchases, which is split pro-rata by how the buyer paid (its real share is
// backed by real fee revenue, so it may earn out like a sale).
//
// Ad rewards are credited ONLY by the AdMob SSV callback (Google-signed) —
// the client never self-reports a reward, it just polls its wallet.

// earnCfg is the server-truth knob set (ads_config columns, migration 0049).
type earnCfg struct {
	Enabled           bool
	RewardPerAd       int64
	DailyCap          int64
	MilestoneEvery    int64
	MilestoneBonus    int64
	StreakMaxBonus    int64
	InviteeCoins      int64
	InviterCoins      int64
	FeeCommissionPct  int64
	PackCommissionPct int64
}

// earnConfig reads the knobs; any DB error reads as disabled (fail closed).
func (d *Deps) earnConfig(ctx context.Context) earnCfg {
	c := earnCfg{}
	_ = d.St.Pool.QueryRow(ctx,
		`SELECT earn_enabled, earn_reward_per_ad, earn_daily_cap, earn_milestone_every,
		        earn_milestone_bonus, earn_streak_max_bonus,
		        referral_coins_invitee, referral_coins_inviter,
		        referral_fee_commission_pct, referral_pack_commission_pct
		   FROM ads_config WHERE id = 1`,
	).Scan(&c.Enabled, &c.RewardPerAd, &c.DailyCap, &c.MilestoneEvery, &c.MilestoneBonus,
		&c.StreakMaxBonus, &c.InviteeCoins, &c.InviterCoins,
		&c.FeeCommissionPct, &c.PackCommissionPct)
	return c
}

// earnDay is the reward-accounting day. UTC, deliberately: one fixed boundary
// beats a per-user timezone guess, and the client shows "resets at HH:MM".
func earnDay(t time.Time) time.Time {
	return t.UTC().Truncate(24 * time.Hour)
}

// streakEndingYesterday counts consecutive reward days ending YESTERDAY (the
// first-ad-of-today bonus asks "how long was the run I'm extending?").
func streakEndingYesterday(ctx context.Context, q *db.Queries, uid uuid.UUID, today time.Time) (int64, error) {
	days, err := q.ListAdRewardDays(ctx, db.ListAdRewardDaysParams{
		UserID: uid, Day: today.AddDate(0, 0, -35),
	})
	if err != nil {
		return 0, err
	}
	seen := make(map[string]bool, len(days))
	for _, d := range days {
		seen[d.Format("2006-01-02")] = true
	}
	var streak int64
	for cur := today.AddDate(0, 0, -1); seen[cur.Format("2006-01-02")]; cur = cur.AddDate(0, 0, -1) {
		streak++
	}
	return streak, nil
}

// handleEarnSSV is the AdMob SSV callback. Contract (proven on Unfyltered):
// verify the ECDSA signature (403 on failure), then ALWAYS ack 200 — Google
// retries any non-2xx, so cap overruns, disabled feature, and transaction
// replays all ack with 200 and simply don't credit.
func (d *Deps) handleEarnSSV(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	q := r.URL.Query()

	msg, ok := ssvMessage(r.URL.RawQuery)
	if !ok || q.Get("signature") == "" || q.Get("key_id") == "" {
		writeErr(w, http.StatusBadRequest, "invalid_request", "missing signature parameters")
		return
	}
	keyID, err := strconv.ParseInt(q.Get("key_id"), 10, 64)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_request", "key_id must be an integer")
		return
	}
	key, err := ssvVerifierKey(ctx, keyID)
	if err != nil {
		// Keys unreachable / unknown id: 503 makes Google retry later rather
		// than dropping a real reward on a transient gstatic failure.
		d.Log.Warn("ssv verifier key lookup failed", "key_id", keyID, "err", err)
		writeErr(w, http.StatusServiceUnavailable, "internal", "something went wrong")
		return
	}
	if !ssvVerify(msg, q.Get("signature"), key) {
		writeErr(w, http.StatusForbidden, "invalid_signature", "signature verification failed")
		return
	}

	// Signature is Google's — everything below acks 200 so it never retries.
	uid, err := uuid.Parse(q.Get("user_id"))
	if err != nil {
		d.Log.Warn("ssv callback with bad user_id", "user_id", q.Get("user_id"))
		writeJSON(w, http.StatusOK, map[string]any{"granted": false})
		return
	}
	if q.Get("custom_data") != "watch_earn" {
		d.Log.Warn("ssv callback with unknown custom_data", "custom_data", q.Get("custom_data"), "user", uid)
		writeJSON(w, http.StatusOK, map[string]any{"granted": false})
		return
	}
	txid := q.Get("transaction_id")
	if txid == "" {
		d.Log.Warn("ssv callback missing transaction_id", "user", uid)
		writeJSON(w, http.StatusOK, map[string]any{"granted": false})
		return
	}

	cfg := d.earnConfig(ctx)
	if !cfg.Enabled || cfg.RewardPerAd <= 0 {
		d.Log.Warn("ssv grant while earn disabled — acked without grant", "user", uid)
		writeJSON(w, http.StatusOK, map[string]any{"granted": false})
		return
	}

	today := earnDay(time.Now())
	granted := false
	var reward int64
	err = d.St.WithTx(ctx, func(qq *db.Queries) error {
		if _, err := qq.GetUserByID(ctx, uid); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return nil // unknown user: ack, never retryable
			}
			return err
		}
		if err := qq.EnsureWallet(ctx, uid); err != nil {
			return err
		}
		// The wallet lock serializes this user's callbacks: cap check + insert
		// are atomic, so a burst of racing callbacks cannot overshoot the cap.
		if _, err := qq.LockWallet(ctx, uid); err != nil {
			return err
		}
		watched, err := qq.CountAdRewardsOnDay(ctx, db.CountAdRewardsOnDayParams{UserID: uid, Day: today})
		if err != nil {
			return err
		}
		if watched >= cfg.DailyCap {
			d.Log.Warn("ssv grant over daily cap — acked without grant", "user", uid)
			return nil
		}
		reward = cfg.RewardPerAd
		// Milestone chest: every Nth ad of the day pays extra.
		if cfg.MilestoneEvery > 0 && (watched+1)%cfg.MilestoneEvery == 0 {
			reward += cfg.MilestoneBonus
		}
		// Streak: the FIRST ad of the day extends yesterday's run.
		if watched == 0 && cfg.StreakMaxBonus > 0 {
			streak, err := streakEndingYesterday(ctx, qq, uid, today)
			if err != nil {
				return err
			}
			if streak > 0 {
				reward += min(streak, cfg.StreakMaxBonus)
			}
		}
		rows, err := qq.InsertAdReward(ctx, db.InsertAdRewardParams{
			UserID: uid, TransactionID: txid, Coins: reward, Day: today,
		})
		if err != nil {
			return err
		}
		if rows == 0 {
			return nil // transaction replay — already credited
		}
		if _, err := qq.AdjustWalletBonus(ctx, db.AdjustWalletBonusParams{UserID: uid, BonusBalance: reward}); err != nil {
			return err
		}
		extID := txid
		if _, err := qq.InsertCoinLedger(ctx, db.InsertCoinLedgerParams{
			UserID: uid, Delta: reward, Kind: "ad_reward", Bucket: "bonus", ExternalID: &extID,
		}); err != nil {
			return err
		}
		granted = true
		return nil
	})
	if err != nil {
		d.Log.Error("ssv grant failed", "user", uid, "err", err)
		writeErr(w, http.StatusServiceUnavailable, "internal", "something went wrong")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"granted": granted, "coins": reward})
}

// handleEarnStatus powers the Watch & Earn + Refer & Earn screens.
func (d *Deps) handleEarnStatus(w http.ResponseWriter, r *http.Request) {
	uid, ok := userID(r)
	if !ok {
		writeErr(w, http.StatusUnauthorized, "unauthorized", "sign in")
		return
	}
	ctx := r.Context()
	cfg := d.earnConfig(ctx)
	today := earnDay(time.Now())

	watched, err := d.St.Q.CountAdRewardsOnDay(ctx, db.CountAdRewardsOnDayParams{UserID: uid, Day: today})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not read rewards")
		return
	}
	coinsToday, err := d.St.Q.SumAdRewardCoinsOnDay(ctx, db.SumAdRewardCoinsOnDayParams{UserID: uid, Day: today})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not read rewards")
		return
	}
	// Streak for DISPLAY includes today once an ad was watched.
	streak, err := func() (int64, error) {
		s, err := streakEndingYesterday(ctx, d.St.Q, uid, today)
		if err != nil {
			return 0, err
		}
		if watched > 0 {
			s++
		}
		return s, nil
	}()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not read rewards")
		return
	}

	// Next reward preview (what the button says).
	next := cfg.RewardPerAd
	if cfg.MilestoneEvery > 0 && (watched+1)%cfg.MilestoneEvery == 0 {
		next += cfg.MilestoneBonus
	}
	if watched == 0 && cfg.StreakMaxBonus > 0 {
		if s, err := streakEndingYesterday(ctx, d.St.Q, uid, today); err == nil && s > 0 {
			next += min(s, cfg.StreakMaxBonus)
		}
	}

	// Referral block.
	u, err := d.St.Q.GetUserByID(ctx, uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "account lookup failed")
		return
	}
	stats, err := d.St.Q.ReferralStats(ctx, uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not read referrals")
		return
	}
	commission, err := d.St.Q.SumLedgerKind(ctx, db.SumLedgerKindParams{UserID: uid, Kind: "referral_commission"})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not read commission")
		return
	}
	refBonus, err := d.St.Q.SumLedgerKind(ctx, db.SumLedgerKindParams{UserID: uid, Kind: "referral_bonus"})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not read bonuses")
		return
	}
	adTotal, err := d.St.Q.SumLedgerKind(ctx, db.SumLedgerKindParams{UserID: uid, Kind: "ad_reward"})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not read rewards")
		return
	}

	// Mint on first view, exactly like handleReferralStats — otherwise a user
	// who only ever opens Refer & Earn (never the old storage-referral screen)
	// would stare at a blank code forever.
	code := d.getOrCreateReferralCode(ctx, u)
	writeJSON(w, http.StatusOK, map[string]any{
		"enabled":          cfg.Enabled,
		"reward_per_ad":    cfg.RewardPerAd,
		"daily_cap":        cfg.DailyCap,
		"watched_today":    watched,
		"coins_today":      coinsToday,
		"next_reward":      next,
		"milestone_every":  cfg.MilestoneEvery,
		"milestone_bonus":  cfg.MilestoneBonus,
		"streak_days":      streak,
		"streak_max_bonus": cfg.StreakMaxBonus,
		"ad_coins_total":   adTotal,
		// The day boundary, so the client can show "resets in Xh".
		"day_resets_at": today.AddDate(0, 0, 1).Format(time.RFC3339),
		"referral": map[string]any{
			"code":          code,
			"invitee_coins": cfg.InviteeCoins,
			"inviter_coins": cfg.InviterCoins,
			"fee_pct":       cfg.FeeCommissionPct,
			"pack_pct":      cfg.PackCommissionPct,
			"invited":       stats.Invited,
			"commission":    commission,
			"bonus_earned":  refBonus,
			// The same /r/<code> link the storage-referral screen shares, so
			// one code works everywhere.
			"share_url": strings.TrimRight(d.PublicWebURL, "/") + "/r/" + code,
		},
	})
}

// grantInviteeSignupCoins pays the invitee's one-time signup bonus. Called
// from applyReferral (best-effort, after the storage grant).
func (d *Deps) grantInviteeSignupCoins(ctx context.Context, inviteeID uuid.UUID) {
	cfg := d.earnConfig(ctx)
	if !cfg.Enabled || cfg.InviteeCoins <= 0 {
		return
	}
	granted := false
	err := d.St.WithTx(ctx, func(q *db.Queries) error {
		rows, err := q.StampInviteeCoins(ctx, inviteeID)
		if err != nil {
			return err
		}
		if rows == 0 {
			return nil // already granted (or no referral row)
		}
		if err := q.EnsureWallet(ctx, inviteeID); err != nil {
			return err
		}
		if _, err := q.LockWallet(ctx, inviteeID); err != nil {
			return err
		}
		if _, err := q.AdjustWalletBonus(ctx, db.AdjustWalletBonusParams{UserID: inviteeID, BonusBalance: cfg.InviteeCoins}); err != nil {
			return err
		}
		note := "signup"
		if _, err := q.InsertCoinLedger(ctx, db.InsertCoinLedgerParams{
			UserID: inviteeID, Delta: cfg.InviteeCoins, Kind: "referral_bonus", Bucket: "bonus", Note: &note,
		}); err != nil {
			return err
		}
		granted = true
		return nil
	})
	if err != nil {
		d.Log.Error("invitee signup coins failed", "err", err, "invitee", inviteeID)
		return
	}
	if granted {
		d.notify(ctx, inviteeID, "market", "Welcome bonus",
			strconv.FormatInt(cfg.InviteeCoins, 10)+" free ByteCoins are in your wallet", "/wallet")
	}
}

// maybeGrantInviterFirstPurchase pays the inviter's one-time bonus when their
// invitee makes a FIRST purchase. MUST run inside a tx that already holds the
// inviter's wallet lock (lock-ordering is the caller's job). Returns coins
// granted (0 = nothing happened).
func maybeGrantInviterFirstPurchase(ctx context.Context, q *db.Queries, cfg earnCfg,
	buyerID, inviterID uuid.UUID) (int64, error) {
	if !cfg.Enabled || cfg.InviterCoins <= 0 {
		return 0, nil
	}
	rows, err := q.StampInviterCoins(ctx, buyerID)
	if err != nil {
		return 0, err
	}
	if rows == 0 {
		return 0, nil
	}
	if _, err := q.AdjustWalletBonus(ctx, db.AdjustWalletBonusParams{UserID: inviterID, BonusBalance: cfg.InviterCoins}); err != nil {
		return 0, err
	}
	note := "invitee first purchase"
	if _, err := q.InsertCoinLedger(ctx, db.InsertCoinLedgerParams{
		UserID: inviterID, Delta: cfg.InviterCoins, Kind: "referral_bonus", Bucket: "bonus", Note: &note,
	}); err != nil {
		return 0, err
	}
	return cfg.InviterCoins, nil
}
