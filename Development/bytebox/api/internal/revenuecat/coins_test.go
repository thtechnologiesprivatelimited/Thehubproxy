package revenuecat

import (
	"encoding/json"
	"testing"
)

func TestCoinsFor(t *testing.T) {
	cases := map[string]int64{
		"bytebox_coins_100":      100,
		"bytebox_coins_200":      200,
		"bytebox_coins_500":      500,
		"bytebox_coins_1000":     1000,
		"bytebox_coins_100:base": 100, // Play may suffix one-time products in some surfaces
		"bytebox_premium_yearly": 0,   // subscription, not a pack
		"bytebox_coins_9999":     0,   // never sold
		"":                       0,
	}
	for in, want := range cases {
		if got := CoinsFor(in); got != want {
			t.Errorf("CoinsFor(%q) = %d, want %d", in, got, want)
		}
	}
}

func TestClassifyCoinMatrix(t *testing.T) {
	coin := "bytebox_coins_200"
	sub := "bytebox_premium_monthly:base"
	cases := []struct {
		typ, product string
		want         CoinAction
	}{
		{"NON_RENEWING_PURCHASE", coin, CoinCredit},
		// REAL refunds arrive as CANCELLATION (cancel_reason CUSTOMER_SUPPORT);
		// RevenueCat has no REFUND/CHARGEBACK event types — those two are
		// matched for forward compatibility only. Losing the CANCELLATION
		// mapping means no coin refund is ever clawed back.
		{"CANCELLATION", coin, CoinClawback},
		{"REFUND", coin, CoinClawback},
		{"CHARGEBACK", coin, CoinClawback},
		{"REFUND_REVERSED", coin, CoinRefundReversed},
		{"TEST", coin, CoinIgnore},
		{"TRANSFER", coin, CoinIgnore},
		{"INITIAL_PURCHASE", coin, CoinIgnore}, // packs never arrive as this type
		{"SUBSCRIBER_ALIAS", coin, CoinIgnore},
		// Subscription products NEVER reach the coin rail, whatever the type.
		{"NON_RENEWING_PURCHASE", sub, CoinIgnore},
		{"CANCELLATION", sub, CoinIgnore},
		{"REFUND", sub, CoinIgnore},
		{"NON_RENEWING_PURCHASE", "", CoinIgnore},
	}
	for _, c := range cases {
		if got := ClassifyCoin(Event{Type: c.typ, ProductID: c.product}); got != c.want {
			t.Errorf("ClassifyCoin(%s, %q) = %v, want %v", c.typ, c.product, got, c.want)
		}
	}
}

// The two rails must never overlap: every coin id is invisible to the
// subscription classifier and every subscription id to the coin classifier.
// One event applying on both rails would double-grant.
func TestCoinAndSubscriptionRailsAreDisjoint(t *testing.T) {
	for id := range coinProducts {
		if PlanFor(id) != "" {
			t.Errorf("coin product %q also maps to a plan — one event would apply twice", id)
		}
		if Classify(Event{Type: "REFUND", ProductID: id}) != ActionIgnore {
			t.Errorf("coin product %q reaches the subscription classifier", id)
		}
	}
	for id := range premiumProducts {
		if CoinsFor(id) != 0 {
			t.Errorf("subscription product %q also maps to coins", id)
		}
	}
}

func TestTxIDFallsBackToEventID(t *testing.T) {
	if got := (Event{TransactionID: "GPA.123", ID: "evt-1"}).TxID(); got != "GPA.123" {
		t.Errorf("TxID with transaction = %q, want GPA.123", got)
	}
	if got := (Event{ID: "evt-1"}).TxID(); got != "evt-1" {
		t.Errorf("TxID fallback = %q, want evt-1", got)
	}
}

func TestParseReadsTransactionIDs(t *testing.T) {
	body := []byte(`{"event":{"id":"evt-9","type":"NON_RENEWING_PURCHASE",` +
		`"app_user_id":"6f1c7e6a-0000-0000-0000-000000000000",` +
		`"product_id":"bytebox_coins_500","transaction_id":"GPA.3345-1122",` +
		`"original_transaction_id":"GPA.3345-1122","store":"PLAY_STORE"}}`)
	ev, err := Parse(body)
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if ev.TransactionID != "GPA.3345-1122" || ev.OriginalTransactionID != "GPA.3345-1122" {
		t.Errorf("transaction ids not parsed: %+v", ev)
	}
	if ClassifyCoin(ev) != CoinCredit {
		t.Errorf("ClassifyCoin(parsed) = %v, want CoinCredit", ClassifyCoin(ev))
	}
	// Round-trip guard: the struct tags stay aligned with RevenueCat's names.
	raw, _ := json.Marshal(ev)
	var back Event
	if err := json.Unmarshal(raw, &back); err != nil || back.TxID() != "GPA.3345-1122" {
		t.Errorf("round trip lost the transaction id: %v %+v", err, back)
	}
}

// The 70/30 split invariant, mirrored from the handler's integer math.
func TestSplitInvariant(t *testing.T) {
	for _, price := range []int64{1, 2, 3, 7, 10, 99, 100, 299, 300, 999, 1000, 123456789} {
		seller := price * 70 / 100
		fee := price - seller
		if seller+fee != price || seller < 0 || fee < 0 {
			t.Errorf("split broken for %d: seller %d fee %d", price, seller, fee)
		}
	}
	if s := int64(300) * 70 / 100; s != 210 {
		t.Errorf("300-coin item: seller = %d, want 210", s)
	}
}
