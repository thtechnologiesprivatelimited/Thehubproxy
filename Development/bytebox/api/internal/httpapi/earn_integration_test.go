//go:build integration

// Integration tests for Watch & Earn + Refer & Earn: the SSV credit path with
// a real ECDSA fixture (signature verification, caps, milestones, streaks,
// replays), the two-bucket purchase split, referral commission and the
// first-purchase inviter bonus. Same DB setup as market_integration_test.go.
package httpapi

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/netsphereofficial-jpg/bytebox-api/internal/revenuecat"
	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// earnOn flips the earn knobs on for the test DB (and restores dark after).
func earnOn(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()
	ctx := context.Background()
	if _, err := pool.Exec(ctx, `UPDATE ads_config SET earn_enabled = true WHERE id = 1`); err != nil {
		t.Fatalf("earn on: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `UPDATE ads_config SET earn_enabled = false WHERE id = 1`)
	})
}

// ssvFixture stands up a fake gstatic key server + a signer for it.
type ssvFixture struct {
	key *ecdsa.PrivateKey
	srv *httptest.Server
}

func newSSVFixture(t *testing.T) *ssvFixture {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("gen key: %v", err)
	}
	der, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	if err != nil {
		t.Fatalf("marshal key: %v", err)
	}
	pemStr := string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: der}))
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"keys": []map[string]any{{"keyId": 1, "pem": pemStr}},
		})
	}))
	prevURL := ssvKeysURL
	ssvKeysURL = srv.URL
	ssvResetKeyCache()
	t.Cleanup(func() {
		ssvKeysURL = prevURL
		ssvResetKeyCache()
		srv.Close()
	})
	return &ssvFixture{key: key, srv: srv}
}

// signedQuery builds the callback query exactly as Google does: content
// params first, then &signature=...&key_id=1 (signature over the
// percent-decoded prefix).
func (f *ssvFixture) signedQuery(t *testing.T, uid uuid.UUID, txid string) string {
	t.Helper()
	params := []string{
		"ad_network=5450213213286189855",
		"ad_unit=9725931877",
		"custom_data=watch_earn",
		"reward_amount=1",
		"reward_item=ByteCoins",
		fmt.Sprintf("timestamp=%d", time.Now().UnixMilli()),
		"transaction_id=" + url.QueryEscape(txid),
		"user_id=" + uid.String(),
	}
	raw := strings.Join(params, "&")
	msg, ok := ssvMessage(raw + "&signature=x&key_id=1")
	if !ok {
		t.Fatalf("fixture query did not parse")
	}
	digest := sha256.Sum256([]byte(msg))
	sig, err := ecdsa.SignASN1(rand.Reader, f.key, digest[:])
	if err != nil {
		t.Fatalf("sign: %v", err)
	}
	return raw + "&signature=" + base64.RawURLEncoding.EncodeToString(sig) + "&key_id=1"
}

// callSSV fires the callback through the REAL handler.
func callSSV(t *testing.T, d *Deps, query string) (int, map[string]any) {
	t.Helper()
	r := httptest.NewRequest("GET", "/v1/ads/ssv?"+query, nil)
	rec := httptest.NewRecorder()
	d.handleEarnSSV(rec, r)
	var body map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &body)
	return rec.Code, body
}

func bonusOf(t *testing.T, pool *pgxpool.Pool, uid uuid.UUID) int64 {
	t.Helper()
	var b int64
	_ = pool.QueryRow(context.Background(),
		`SELECT COALESCE((SELECT bonus_balance FROM wallets WHERE user_id = $1), 0)`, uid).Scan(&b)
	return b
}

func TestSSVCreditsCapsMilestonesAndReplay(t *testing.T) {
	d, pool := testDeps(t)
	earnOn(t, pool)
	fix := newSSVFixture(t)
	user := mkUser(t, pool, 1<<40)

	// Tampered signature is refused outright.
	bad := fix.signedQuery(t, user, "tx-tamper")
	bad = strings.Replace(bad, "watch_earn", "watch_evil", 1)
	if code, _ := callSSV(t, d, bad); code != 403 {
		t.Fatalf("tampered callback code = %d, want 403", code)
	}

	// Shrink the knobs so the cap is reachable: cap 6, milestone every 3 (+5).
	ctx := context.Background()
	if _, err := pool.Exec(ctx, `UPDATE ads_config SET earn_daily_cap = 6, earn_milestone_every = 3, earn_milestone_bonus = 5, earn_reward_per_ad = 2 WHERE id = 1`); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `UPDATE ads_config SET earn_daily_cap = 20, earn_milestone_every = 5, earn_milestone_bonus = 5, earn_reward_per_ad = 2 WHERE id = 1`)
	})

	// 6 valid views: 2+2+7(milestone)+2+2+7 = 22 bonus coins.
	total := int64(0)
	for i := 1; i <= 6; i++ {
		code, body := callSSV(t, d, fix.signedQuery(t, user, fmt.Sprintf("tx-%d", i)))
		if code != 200 || body["granted"] != true {
			t.Fatalf("view %d: code=%d body=%v", i, code, body)
		}
		total += int64(body["coins"].(float64))
	}
	if total != 22 {
		t.Errorf("total credited = %d, want 22 (2,2,7,2,2,7)", total)
	}
	if got := bonusOf(t, pool, user); got != 22 {
		t.Errorf("bonus balance = %d, want 22", got)
	}

	// 7th view: over cap — acked, not granted.
	if code, body := callSSV(t, d, fix.signedQuery(t, user, "tx-7")); code != 200 || body["granted"] != false {
		t.Fatalf("over-cap: code=%d body=%v", code, body)
	}
	// Replay of an already-credited transaction — acked, not granted.
	if code, body := callSSV(t, d, fix.signedQuery(t, user, "tx-1")); code != 200 || body["granted"] != false {
		t.Fatalf("replay: code=%d body=%v", code, body)
	}
	if got := bonusOf(t, pool, user); got != 22 {
		t.Errorf("bonus after cap+replay = %d, want 22", got)
	}
	// Real balance untouched: ad coins are bonus-bucket only.
	if got := balanceOf(t, d, user); got != 0 {
		t.Errorf("real balance = %d, want 0", got)
	}
	ledgerInvariant(t, pool, user)
}

func TestBonusSpendsFirstAndSellerSplitStaysPromotional(t *testing.T) {
	d, pool := testDeps(t)
	earnOn(t, pool)
	fix := newSSVFixture(t)
	ctx := context.Background()

	seller := mkUser(t, pool, 1<<40)
	buyer := mkUser(t, pool, 1<<40)
	f := mkFile(t, pool, seller, nil, "split.pdf", 10)
	item := mkStoreWithItem(t, d, pool, seller, &f, nil, 100)

	// Buyer: 500 real (pack) + 4 bonus (2 ads at default knobs = 2+2).
	creditPack(t, d, buyer, "bytebox_coins_500", "GPA.split-real")
	for i := 0; i < 2; i++ {
		if _, body := callSSV(t, d, fix.signedQuery(t, buyer, fmt.Sprintf("tx-split-%d", i))); body["granted"] != true {
			t.Fatalf("ad %d not granted: %v", i, body)
		}
	}
	if got := bonusOf(t, pool, buyer); got != 4 {
		t.Fatalf("buyer bonus = %d, want 4", got)
	}

	// Price 100: bonus 4 spends first, real covers 96.
	if _, err := d.purchaseItem(ctx, buyer, item); err != nil {
		t.Fatalf("purchase: %v", err)
	}
	if got := bonusOf(t, pool, buyer); got != 0 {
		t.Errorf("buyer bonus after = %d, want 0", got)
	}
	if got := balanceOf(t, d, buyer); got != 404 { // 500 - 96
		t.Errorf("buyer real after = %d, want 404", got)
	}
	// Seller's 70 split pro-rata: real 70*96/100=67, bonus 3.
	if got := balanceOf(t, d, seller); got != 67 {
		t.Errorf("seller real = %d, want 67", got)
	}
	if got := bonusOf(t, pool, seller); got != 3 {
		t.Errorf("seller bonus = %d, want 3", got)
	}
	// Withdrawable == real earnings only.
	var earned int64
	_ = pool.QueryRow(ctx, `SELECT total_earned FROM wallets WHERE user_id = $1`, seller).Scan(&earned)
	if earned != 67 {
		t.Errorf("seller total_earned = %d, want 67 (bonus share must not earn out)", earned)
	}
	// Order records the promotional share.
	var bonusUsed int64
	_ = pool.QueryRow(ctx, `SELECT bonus_coins_used FROM market_orders WHERE buyer_id = $1`, buyer).Scan(&bonusUsed)
	if bonusUsed != 4 {
		t.Errorf("order bonus_coins_used = %d, want 4", bonusUsed)
	}
	ledgerInvariant(t, pool, buyer)
	ledgerInvariant(t, pool, seller)
}

func TestReferralCommissionAndFirstPurchaseBonus(t *testing.T) {
	d, pool := testDeps(t)
	earnOn(t, pool)
	ctx := context.Background()

	inviter := mkUser(t, pool, 1<<40)
	invitee := mkUser(t, pool, 1<<40)
	seller := mkUser(t, pool, 1<<40)

	// Wire the referral like applyReferral does.
	if _, err := pool.Exec(ctx,
		`INSERT INTO referrals (inviter_id, invitee_id, reward_bytes) VALUES ($1, $2, 0)`,
		inviter, invitee); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE users SET referred_by = $1 WHERE id = $2`, inviter, invitee); err != nil {
		t.Fatal(err)
	}

	// Invitee signup bonus (the applyReferral hook), idempotent.
	d.grantInviteeSignupCoins(ctx, invitee)
	d.grantInviteeSignupCoins(ctx, invitee)
	if got := bonusOf(t, pool, invitee); got != 50 {
		t.Fatalf("invitee signup bonus = %d, want 50 (once)", got)
	}

	// Invitee's FIRST purchase: a 1000-coin pack → inviter gets 100 first-purchase
	// bonus + 5% pack commission (50), all bonus-bucket.
	creditPack(t, d, invitee, "bytebox_coins_1000", "GPA.ref-pack")
	if got := bonusOf(t, pool, inviter); got != 150 {
		t.Fatalf("inviter bonus after pack = %d, want 150 (100 first-purchase + 50 commission)", got)
	}
	// Second pack: commission only, no second first-purchase bonus.
	creditPack(t, d, invitee, "bytebox_coins_1000", "GPA.ref-pack2")
	if got := bonusOf(t, pool, inviter); got != 200 {
		t.Fatalf("inviter bonus after 2nd pack = %d, want 200", got)
	}

	// Marketplace purchase by the invitee: price 1000, fee 300 → inviter
	// commission 10% of fee = 30, pro-rata by payment mix.
	f := mkFile(t, pool, seller, nil, "ref.pdf", 10)
	item := mkStoreWithItem(t, d, pool, seller, &f, nil, 1000)
	preReal, preBonus := balanceOf(t, d, inviter), bonusOf(t, pool, inviter)
	if _, err := d.purchaseItem(ctx, invitee, item); err != nil {
		t.Fatalf("purchase: %v", err)
	}
	// Invitee paid with bonus 50 first, real 950: comReal = 30*950/1000 = 28, comBonus = 2.
	if got := balanceOf(t, d, inviter) - preReal; got != 28 {
		t.Errorf("inviter commission real = %d, want 28", got)
	}
	if got := bonusOf(t, pool, inviter) - preBonus; got != 2 {
		t.Errorf("inviter commission bonus = %d, want 2", got)
	}
	// The real commission is withdrawable earnings.
	var earned int64
	_ = pool.QueryRow(ctx, `SELECT total_earned FROM wallets WHERE user_id = $1`, inviter).Scan(&earned)
	if earned != 28 {
		t.Errorf("inviter total_earned = %d, want 28", earned)
	}
	ledgerInvariant(t, pool, inviter)
	ledgerInvariant(t, pool, invitee)
	ledgerInvariant(t, pool, seller)
}

func TestEarnDarkGrantsNothing(t *testing.T) {
	d, pool := testDeps(t)
	// earn_enabled stays FALSE.
	fix := newSSVFixture(t)
	user := mkUser(t, pool, 1<<40)

	if code, body := callSSV(t, d, fix.signedQuery(t, user, "tx-dark")); code != 200 || body["granted"] != false {
		t.Fatalf("dark SSV: code=%d body=%v", code, body)
	}
	d.grantInviteeSignupCoins(context.Background(), user)
	if got := bonusOf(t, pool, user); got != 0 {
		t.Errorf("dark grants leaked: bonus = %d", got)
	}
}

func TestPackClawbackUnaffectedByBuckets(t *testing.T) {
	d, pool := testDeps(t)
	earnOn(t, pool)
	fix := newSSVFixture(t)
	user := mkUser(t, pool, 1<<40)

	creditPack(t, d, user, "bytebox_coins_500", "GPA.buck-claw")
	if _, body := callSSV(t, d, fix.signedQuery(t, user, "tx-claw")); body["granted"] != true {
		t.Fatal("ad grant failed")
	}
	// Refund the pack: real goes -0? 500-500=0; bonus untouched.
	if _, err := d.applyCoinEvent(context.Background(), revenuecat.Event{
		ID: "evt-buck-claw", Type: "CANCELLATION", AppUserID: user.String(),
		ProductID: "bytebox_coins_500", TransactionID: "GPA.buck-claw",
	}, revenuecat.CoinClawback); err != nil {
		t.Fatal(err)
	}
	if got := balanceOf(t, d, user); got != 0 {
		t.Errorf("real after clawback = %d, want 0", got)
	}
	if got := bonusOf(t, pool, user); got != 2 {
		t.Errorf("bonus after clawback = %d, want 2 (untouched)", got)
	}
	ledgerInvariant(t, pool, user)
}

// THE collusion attack the refund cascade exists to kill: B buys packs with a
// card, spends them in A's store (A's 70% becomes withdrawable earnings), then
// refunds the packs through Play. Before the cascade, A kept the money and
// could withdraw real USDT funded entirely by a refunded payment.
func TestRefundCascadeKillsCollusionPayout(t *testing.T) {
	d, pool := testDeps(t)
	earnOn(t, pool)
	ctx := context.Background()

	seller := mkUser(t, pool, 1<<40) // A (the accomplice store)
	buyer := mkUser(t, pool, 1<<40)  // B (buys and refunds)
	f := mkFile(t, pool, seller, nil, "bait.pdf", 10)
	item := mkStoreWithItem(t, d, pool, seller, &f, nil, 1000)

	creditPack(t, d, buyer, "bytebox_coins_1000", "GPA.collude")
	if _, err := d.purchaseItem(ctx, buyer, item); err != nil {
		t.Fatalf("purchase: %v", err)
	}
	if got := balanceOf(t, d, seller); got != 700 {
		t.Fatalf("seller balance = %d, want 700", got)
	}
	// A queues a payout for the full earnings before the refund lands.
	if _, err := d.createWithdrawal(ctx, seller, 1000, "TXaddressaddressaddress", "USDT-TRC20"); err == nil {
		t.Fatal("withdrawal above earnings should have been refused")
	}

	// Play refunds the pack (money fully returned to B).
	if _, err := d.applyCoinEvent(ctx, revenuecat.Event{
		ID: "evt-collude", Type: "CANCELLATION", AppUserID: buyer.String(),
		ProductID: "bytebox_coins_1000", TransactionID: "GPA.collude",
	}, revenuecat.CoinClawback); err != nil {
		t.Fatalf("clawback: %v", err)
	}

	// The seller's credit is clawed back — balance AND earnings.
	if got := balanceOf(t, d, seller); got != 0 {
		t.Errorf("seller balance after refund = %d, want 0", got)
	}
	var earned int64
	_ = pool.QueryRow(ctx, `SELECT total_earned FROM wallets WHERE user_id = $1`, seller).Scan(&earned)
	if earned != 0 {
		t.Errorf("seller total_earned after refund = %d, want 0 (must not stay withdrawable)", earned)
	}
	// And they cannot cash anything out.
	if _, err := d.createWithdrawal(ctx, seller, 1000, "TXaddressaddressaddress", "USDT-TRC20"); err == nil {
		t.Error("seller could still withdraw after the funding purchase was refunded")
	}
	// The buyer's debt is settled down to the platform fee it wrote off (300).
	if got := balanceOf(t, d, buyer); got != -300 {
		t.Errorf("buyer balance = %d, want -300 (only the written-off fee remains)", got)
	}
	ledgerInvariant(t, pool, buyer)
	ledgerInvariant(t, pool, seller)
}

// A pending payout must be pulled back when the purchase that funded it is
// refunded — otherwise the money walks out mid-flight.
func TestRefundCascadePullsBackSellerPayout(t *testing.T) {
	d, pool := testDeps(t)
	earnOn(t, pool)
	ctx := context.Background()

	seller := mkUser(t, pool, 1<<40)
	buyer := mkUser(t, pool, 1<<40)
	f := mkFile(t, pool, seller, nil, "big.pdf", 10)
	item := mkStoreWithItem(t, d, pool, seller, &f, nil, 2000)

	// Two packs so the buyer can afford a 2000-coin item (seller earns 1400).
	creditPack(t, d, buyer, "bytebox_coins_1000", "GPA.pull-1")
	creditPack(t, d, buyer, "bytebox_coins_1000", "GPA.pull-2")
	if _, err := d.purchaseItem(ctx, buyer, item); err != nil {
		t.Fatalf("purchase: %v", err)
	}
	wd, err := d.createWithdrawal(ctx, seller, 1400, "TXaddressaddressaddress", "USDT-TRC20")
	if err != nil {
		t.Fatalf("withdraw: %v", err)
	}
	if got := balanceOf(t, d, seller); got != 0 {
		t.Fatalf("seller balance after hold = %d, want 0", got)
	}

	// Refund ONE of the two packs.
	if _, err := d.applyCoinEvent(ctx, revenuecat.Event{
		ID: "evt-pull", Type: "CANCELLATION", AppUserID: buyer.String(),
		ProductID: "bytebox_coins_1000", TransactionID: "GPA.pull-1",
	}, revenuecat.CoinClawback); err != nil {
		t.Fatalf("clawback: %v", err)
	}
	var status string
	_ = pool.QueryRow(ctx, `SELECT status FROM withdrawals WHERE id = $1`, wd.ID).Scan(&status)
	if status != "rejected" {
		t.Errorf("withdrawal status = %q, want rejected (auto-returned)", status)
	}
	ledgerInvariant(t, pool, seller)
	ledgerInvariant(t, pool, buyer)
}

// The invitee's free signup coins must not qualify as the "first purchase"
// that pays the inviter — that is a zero-cost coin printer.
func TestSignupCoinsDoNotPayTheInviter(t *testing.T) {
	d, pool := testDeps(t)
	earnOn(t, pool)
	ctx := context.Background()

	inviter := mkUser(t, pool, 1<<40)
	invitee := mkUser(t, pool, 1<<40)
	if _, err := pool.Exec(ctx,
		`INSERT INTO referrals (inviter_id, invitee_id, reward_bytes) VALUES ($1, $2, 0)`,
		inviter, invitee); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE users SET referred_by = $1 WHERE id = $2`, inviter, invitee); err != nil {
		t.Fatal(err)
	}
	d.grantInviteeSignupCoins(ctx, invitee) // +50 bonus, free

	// The inviter's own 1-coin item, bought entirely with those free coins.
	f := mkFile(t, pool, inviter, nil, "bait.pdf", 5)
	item := mkStoreWithItem(t, d, pool, inviter, &f, nil, 1)
	if _, err := d.purchaseItem(ctx, invitee, item); err != nil {
		t.Fatalf("purchase: %v", err)
	}
	// The inviter gets the (bonus-funded) 70% of 1 coin = 0, and NOTHING else.
	if got := bonusOf(t, pool, inviter); got != 0 {
		t.Errorf("inviter bonus = %d, want 0 — free signup coins must not trigger the bonus", got)
	}
	var stamped bool
	_ = pool.QueryRow(ctx, `SELECT inviter_coins_granted_at IS NOT NULL FROM referrals WHERE invitee_id = $1`, invitee).Scan(&stamped)
	if stamped {
		t.Error("first-purchase stamp was consumed by a bonus-funded purchase")
	}

	// A REAL purchase still pays it.
	creditPack(t, d, invitee, "bytebox_coins_100", "GPA.real-first")
	f2 := mkFile(t, pool, inviter, nil, "real.pdf", 5)
	it2, _ := d.St.Q.CreateStoreItem(ctx, db.CreateStoreItemParams{
		StoreID: item.StoreID, FileID: &f2, Title: "Real", PriceCoins: 60,
	})
	item2, _ := d.St.Q.GetStoreItem(ctx, it2.ID)
	if _, err := d.purchaseItem(ctx, invitee, item2); err != nil {
		t.Fatalf("real purchase: %v", err)
	}
	if got := bonusOf(t, pool, inviter); got < 100 {
		t.Errorf("inviter bonus after a real purchase = %d, want >= 100", got)
	}
	ledgerInvariant(t, pool, inviter)
	ledgerInvariant(t, pool, invitee)
}

// Pack commission must not survive a refund of that pack.
func TestPackCommissionReversedOnRefund(t *testing.T) {
	d, pool := testDeps(t)
	earnOn(t, pool)
	ctx := context.Background()

	inviter := mkUser(t, pool, 1<<40)
	invitee := mkUser(t, pool, 1<<40)
	if _, err := pool.Exec(ctx,
		`INSERT INTO referrals (inviter_id, invitee_id, reward_bytes) VALUES ($1, $2, 0)`,
		inviter, invitee); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE users SET referred_by = $1 WHERE id = $2`, inviter, invitee); err != nil {
		t.Fatal(err)
	}

	creditPack(t, d, invitee, "bytebox_coins_1000", "GPA.comm-refund")
	if got := bonusOf(t, pool, inviter); got != 150 {
		t.Fatalf("inviter bonus = %d, want 150 (100 first-purchase + 50 commission)", got)
	}
	if _, err := d.applyCoinEvent(ctx, revenuecat.Event{
		ID: "evt-comm-refund", Type: "CANCELLATION", AppUserID: invitee.String(),
		ProductID: "bytebox_coins_1000", TransactionID: "GPA.comm-refund",
	}, revenuecat.CoinClawback); err != nil {
		t.Fatalf("clawback: %v", err)
	}
	// The 50-coin commission is taken back; the one-time first-purchase bonus
	// stays (it is not proportional to the refunded money and cannot be farmed
	// — the stamp only ever fires once per invitee).
	if got := bonusOf(t, pool, inviter); got != 100 {
		t.Errorf("inviter bonus after refund = %d, want 100 (commission reversed)", got)
	}
	ledgerInvariant(t, pool, inviter)
	ledgerInvariant(t, pool, invitee)
}

var _ = db.Wallet{} // keep the import when builds shuffle
