package httpapi

import (
	"context"
	"crypto/rand"
	"net/http"
	"strings"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// referralReward is the bonus storage granted to BOTH the inviter and the
// invitee when a referral code is redeemed at signup.
const referralReward = 5 * 1024 * 1024 * 1024 // 5 GiB

// referralAlphabet excludes ambiguous glyphs (0/O, 1/I) so codes are easy to
// read aloud and type.
const referralAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

func genReferralCode() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	out := make([]byte, len(b))
	for i, x := range b {
		out[i] = referralAlphabet[int(x)%len(referralAlphabet)]
	}
	return string(out)
}

// getOrCreateReferralCode lazily assigns a code the first time a user needs one,
// retrying on the rare unique collision.
func (d *Deps) getOrCreateReferralCode(ctx context.Context, u db.User) string {
	if u.ReferralCode != nil && *u.ReferralCode != "" {
		return *u.ReferralCode
	}
	for i := 0; i < 5; i++ {
		code := genReferralCode()
		if err := d.St.Q.SetUserReferralCode(ctx, db.SetUserReferralCodeParams{ID: u.ID, ReferralCode: &code}); err == nil {
			return code
		}
	}
	return ""
}

// applyReferral links the invitee to the inviter and rewards both with bonus
// storage, exactly once per invitee. Best-effort: any failure leaves signup
// unaffected.
func (d *Deps) applyReferral(ctx context.Context, invitee db.User, rawCode string) {
	code := strings.ToUpper(strings.TrimSpace(rawCode))
	if code == "" {
		return
	}
	inviter, err := d.St.Q.GetUserByReferralCode(ctx, code)
	if err != nil || inviter.ID == invitee.ID {
		return
	}
	n, err := d.St.Q.CreateReferral(ctx, db.CreateReferralParams{
		InviterID: inviter.ID, InviteeID: invitee.ID, RewardBytes: referralReward,
	})
	if err != nil || n == 0 {
		return // already referred, or a race — never double-reward
	}
	_ = d.St.Q.SetUserReferredBy(ctx, db.SetUserReferredByParams{ID: invitee.ID, ReferredBy: &inviter.ID})
	_ = d.St.Q.AddQuotaBytes(ctx, db.AddQuotaBytesParams{ID: inviter.ID, QuotaBytes: referralReward})
	_ = d.St.Q.AddQuotaBytes(ctx, db.AddQuotaBytesParams{ID: invitee.ID, QuotaBytes: referralReward})
	d.notify(ctx, inviter.ID, "referral", "You earned 5 GB!",
		"Someone joined ByteBox with your referral code.", "/account/referral")
	// ByteCoin welcome bonus for the invitee (earn feature; no-op while dark).
	// The INVITER's coin bonus deliberately waits for the invitee's first
	// purchase — signup alone must not pay it, or fake accounts print coins.
	d.grantInviteeSignupCoins(ctx, invitee.ID)
}

// handleReferralStats returns the caller's referral code + invite/earn totals,
// minting a code on first view.
func (d *Deps) handleReferralStats(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	u, err := d.St.Q.GetUserByID(r.Context(), uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "account lookup failed")
		return
	}
	code := d.getOrCreateReferralCode(r.Context(), u)
	stats, _ := d.St.Q.ReferralStats(r.Context(), uid)
	writeJSON(w, http.StatusOK, map[string]any{
		"code":         code,
		"invited":      stats.Invited,
		"earned_bytes": stats.EarnedBytes,
		"reward_bytes": int64(referralReward),
		"share_url":    strings.TrimRight(d.PublicWebURL, "/") + "/r/" + code,
	})
}
