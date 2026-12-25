// Package revenuecat parses RevenueCat webhook deliveries and maps store
// products onto ByteBox plans.
//
// RevenueCat is the grant authority for store purchases; this package holds the
// pure logic (parsing, product->plan mapping, auth) so it is unit-testable
// without a database.
package revenuecat

import (
	"crypto/subtle"
	"encoding/json"
	"strings"
	"time"
)

// premiumProducts are the store product ids that grant the `premium` plan.
//
// Keys are BASE ids (no base-plan suffix) -- see BaseProductID.
//
// NEVER remove an id from this map, even after retiring it from the paywall: a
// revoke (EXPIRATION/REFUND/CHARGEBACK) for an unrecognised product is ignored,
// so a departed SKU would leave its last buyers on premium until natural expiry.
var premiumProducts = map[string]bool{
	"bytebox_premium_weekly":  true,
	"bytebox_premium_monthly": true,
	"bytebox_premium_yearly":  true,
}

// PlanFree and PlanPremium mirror the `plans` table ids.
const (
	PlanFree    = "free"
	PlanPremium = "premium"
)

// coinProducts maps consumable ByteCoin pack ids to the coins they grant
// (1 INR = 2 coins, exact). Keys are BASE ids -- see BaseProductID.
//
// NEVER remove an id from this map, even after retiring a pack: a
// REFUND/CHARGEBACK for an unrecognised product is ignored, so a departed SKU
// could be refunded without its coins ever being clawed back.
var coinProducts = map[string]int64{
	"bytebox_coins_100":  100,
	"bytebox_coins_200":  200,
	"bytebox_coins_500":  500,
	"bytebox_coins_1000": 1000,
}

// CoinsFor maps a raw store product id to a pack size. 0 = not a coin pack.
func CoinsFor(productID string) int64 {
	return coinProducts[BaseProductID(productID)]
}

// CoinPackIDs lists the sellable pack ids (for the server-truth catalog).
func CoinPackIDs() []string {
	return []string{"bytebox_coins_100", "bytebox_coins_200", "bytebox_coins_500", "bytebox_coins_1000"}
}

// BaseProductID strips a store's base-plan suffix.
//
// Google Play reports a subscription's identifier as `<subscriptionId>:<basePlanId>`
// (e.g. `bytebox_premium_yearly:base`) while StoreKit reports it bare. This
// MUST stay a general split on ':' and never a hardcoded ":base" strip --
// base-plan ids are author-chosen and differ per product across the portfolio.
// Without this, every real Android webhook fails to match and the buyer is
// silently granted nothing.
func BaseProductID(productID string) string {
	if i := strings.IndexByte(productID, ':'); i >= 0 {
		return productID[:i]
	}
	return productID
}

// PlanFor maps a raw store product id to a ByteBox plan id. Empty = not ours.
//
// RevenueCat dashboard promotional grants arrive with a pseudo product id of
// the form `rc_promo_<entitlement id>_<duration>` (our entitlement id is
// `premium`). Without the prefix match, granting someone premium from the RC
// dashboard silently does nothing server-side — the event classifies as
// ActionIgnore and the operator has no error to see.
func PlanFor(productID string) string {
	base := BaseProductID(productID)
	if premiumProducts[base] || strings.HasPrefix(base, "rc_promo_premium") {
		return PlanPremium
	}
	return ""
}

// Event is the inner `event` object of a RevenueCat webhook delivery.
type Event struct {
	ID              string   `json:"id"`
	Type            string   `json:"type"`
	AppUserID       string   `json:"app_user_id"`
	OriginalAppID   string   `json:"original_app_user_id"`
	ProductID       string   `json:"product_id"`
	NewProductID    string   `json:"new_product_id"`
	PeriodType      string   `json:"period_type"`
	Store           string   `json:"store"`
	Environment     string   `json:"environment"`
	EntitlementIDs  []string `json:"entitlement_ids"`
	PurchasedAtMS   int64    `json:"purchased_at_ms"`
	ExpirationAtMS  int64    `json:"expiration_at_ms"`
	EventTimestampMS int64   `json:"event_timestamp_ms"`
	TransferredFrom []string `json:"transferred_from"`
	TransferredTo   []string `json:"transferred_to"`

	// Store transaction ids; the coin rail's idempotency key. A restore can
	// replay the SAME transaction in a NEW webhook event, so dedupe must key on
	// the transaction, never the event id.
	TransactionID         string `json:"transaction_id"`
	OriginalTransactionID string `json:"original_transaction_id"`
}

// TxID is the idempotency key for one store transaction: the store transaction
// id when present, else the event id (worse -- see TransactionID -- but never
// empty, so a malformed delivery cannot bypass the claim table).
func (e Event) TxID() string {
	if e.TransactionID != "" {
		return e.TransactionID
	}
	return e.ID
}

type payload struct {
	Event Event `json:"event"`
}

// Parse extracts the event from a webhook body.
func Parse(body []byte) (Event, error) {
	var p payload
	if err := json.Unmarshal(body, &p); err != nil {
		return Event{}, err
	}
	return p.Event, nil
}

// EventTime is when the event happened at RevenueCat, used as the
// out-of-order guard. Falls back to purchase time, then now.
func (e Event) EventTime() time.Time {
	switch {
	case e.EventTimestampMS > 0:
		return time.UnixMilli(e.EventTimestampMS).UTC()
	case e.PurchasedAtMS > 0:
		return time.UnixMilli(e.PurchasedAtMS).UTC()
	default:
		return time.Now().UTC()
	}
}

// Expiry is the access expiry, or nil when the store reports none.
func (e Event) Expiry() *time.Time {
	if e.ExpirationAtMS <= 0 {
		return nil
	}
	t := time.UnixMilli(e.ExpirationAtMS).UTC()
	return &t
}

// Sandbox reports whether the event came from a test/sandbox purchase.
// Google Play classifies licensed-tester purchases as sandbox, so these MUST be
// accepted during internal-track verification -- the webhook is registered for
// all environments deliberately.
func (e Event) Sandbox() bool {
	return strings.EqualFold(e.Environment, "SANDBOX")
}

// Store normalises RevenueCat's store name.
func (e Event) NormalizedStore() string {
	switch strings.ToUpper(e.Store) {
	case "PLAY_STORE":
		return "play_store"
	case "APP_STORE", "MAC_APP_STORE":
		return "app_store"
	case "PROMOTIONAL":
		return "promo"
	default:
		return strings.ToLower(e.Store)
	}
}

// Action is what a delivery should do to the subscription ledger.
type Action int

const (
	// ActionIgnore acknowledges the delivery and changes nothing.
	ActionIgnore Action = iota
	// ActionActive marks the subscription live through its expiry.
	ActionActive
	// ActionExpire ends access immediately (refund, chargeback, lapse).
	ActionExpire
	// ActionTransfer moves a purchase between app_user_ids.
	ActionTransfer
)

// Classify decides what an event means for us.
//
// CANCELLATION and BILLING_ISSUE deliberately stay ActionActive: cancelling
// only stops auto-renew, and access continues until current_period_end. The
// expiry check in the ledger -- not the event -- is what ends access.
func Classify(e Event) Action {
	if e.Type == "TRANSFER" {
		return ActionTransfer
	}
	// Everything below is keyed on a product we actually sell.
	if PlanFor(e.ProductID) == "" {
		return ActionIgnore
	}
	switch e.Type {
	// NON_RENEWING_PURCHASE is how RC delivers a dashboard promotional grant
	// (and any future one-off premium product). Coin packs also arrive under
	// this type but never reach here: ClassifyCoin intercepts them first in the
	// webhook handler, and the PlanFor guard above ignores them anyway.
	case "INITIAL_PURCHASE", "RENEWAL", "UNCANCELLATION", "PRODUCT_CHANGE",
		"SUBSCRIPTION_EXTENDED", "TEMPORARY_ENTITLEMENT_GRANT",
		"NON_RENEWING_PURCHASE":
		return ActionActive
	case "CANCELLATION", "BILLING_ISSUE":
		return ActionActive
	case "EXPIRATION", "REFUND", "CHARGEBACK":
		return ActionExpire
	default:
		// TEST, SUBSCRIBER_ALIAS, INVOICE_ISSUANCE, ...
		return ActionIgnore
	}
}

// CoinAction is what a delivery should do to a ByteCoin wallet.
type CoinAction int

const (
	// CoinIgnore acknowledges the delivery and changes nothing.
	CoinIgnore CoinAction = iota
	// CoinCredit adds the pack's coins to the buyer's wallet.
	CoinCredit
	// CoinClawback removes the pack's coins (refund/chargeback). The balance
	// may go negative; spending paths block until it recovers.
	CoinClawback
	// CoinRefundReversed re-credits a pack whose refund the store later denied.
	CoinRefundReversed
)

// ClassifyCoin decides what an event means for the coin rail. It runs BEFORE
// Classify in the webhook handler; the two can never overlap because a product
// id is in coinProducts or premiumProducts, never both.
//
// REFUNDS ARRIVE AS "CANCELLATION". RevenueCat's webhook vocabulary has NO
// REFUND or CHARGEBACK event type: a refunded purchase is delivered as
// CANCELLATION with cancel_reason CUSTOMER_SUPPORT (docs: event-types-and-
// fields). For a consumable there is no auto-renew to cancel and no
// EXPIRATION backstop the way subscriptions have, so CANCELLATION on a coin
// product can only mean a refund — mapping it anywhere else leaves every real
// refund uncollected forever. REFUND/CHARGEBACK stay matched as forward
// compatibility only.
func ClassifyCoin(e Event) CoinAction {
	if CoinsFor(e.ProductID) == 0 {
		return CoinIgnore
	}
	switch e.Type {
	case "NON_RENEWING_PURCHASE":
		return CoinCredit
	case "CANCELLATION", "REFUND", "CHARGEBACK":
		return CoinClawback
	case "REFUND_REVERSED":
		return CoinRefundReversed
	default:
		// TEST, TRANSFER (wallet balances are server-side per user; nothing to
		// move), SUBSCRIBER_ALIAS, ...
		return CoinIgnore
	}
}

// ValidBearer checks an `Authorization: Bearer <token>` header in constant time.
//
// Fail-closed: an empty configured token rejects every delivery rather than
// accepting all of them.
func ValidBearer(header, token string) bool {
	if token == "" {
		return false
	}
	const prefix = "Bearer "
	if !strings.HasPrefix(header, prefix) {
		return false
	}
	got := strings.TrimSpace(strings.TrimPrefix(header, prefix))
	return subtle.ConstantTimeCompare([]byte(got), []byte(token)) == 1
}
