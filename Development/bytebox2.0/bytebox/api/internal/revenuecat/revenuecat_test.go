package revenuecat

import (
	"encoding/json"
	"testing"
)

// The exact identifiers Google Play reports for the live ByteBox catalog.
// Play returns `<subscriptionId>:<basePlanId>`; these are the real strings from
// the store, not invented ones. If the catalog changes, this list must change
// with it -- a mismatch here means real buyers are granted nothing.
var livePlayIdentifiers = []string{
	"bytebox_premium_weekly:base",
	"bytebox_premium_monthly:base",
	"bytebox_premium_yearly:base",
}

func TestLivePlayIdentifiersGrantPremium(t *testing.T) {
	for _, id := range livePlayIdentifiers {
		if got := PlanFor(id); got != PlanPremium {
			t.Errorf("PlanFor(%q) = %q, want %q — every real Android purchase would grant nothing", id, got, PlanPremium)
		}
	}
}

func TestBaseProductIDIsAGeneralSplit(t *testing.T) {
	cases := map[string]string{
		"bytebox_premium_yearly:base":    "bytebox_premium_yearly",
		"bytebox_premium_weekly:weekly":  "bytebox_premium_weekly", // author-chosen base plan id
		"bytebox_premium_monthly":        "bytebox_premium_monthly", // StoreKit reports it bare
		"bytebox_premium_yearly:p1y:x":   "bytebox_premium_yearly",
		"":                               "",
	}
	for in, want := range cases {
		if got := BaseProductID(in); got != want {
			t.Errorf("BaseProductID(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestUnknownProductNeverGrants(t *testing.T) {
	for _, id := range []string{"", "uf_plus_weekly:base", "some_other_sku", "bytebox_premium"} {
		if PlanFor(id) != "" {
			t.Errorf("PlanFor(%q) granted a plan; unknown products must never grant", id)
		}
	}
}

func TestClassify(t *testing.T) {
	p := "bytebox_premium_monthly:base"
	cases := []struct {
		typ  string
		prod string
		want Action
	}{
		{"INITIAL_PURCHASE", p, ActionActive},
		{"RENEWAL", p, ActionActive},
		{"UNCANCELLATION", p, ActionActive},
		{"PRODUCT_CHANGE", p, ActionActive},
		// Cancelling only stops auto-renew; access runs to current_period_end.
		{"CANCELLATION", p, ActionActive},
		{"BILLING_ISSUE", p, ActionActive},
		{"EXPIRATION", p, ActionExpire},
		{"REFUND", p, ActionExpire},
		{"CHARGEBACK", p, ActionExpire},
		{"TEST", p, ActionIgnore},
		{"SUBSCRIBER_ALIAS", p, ActionIgnore},
		// A product we don't sell must never move the ledger...
		{"INITIAL_PURCHASE", "not_ours", ActionIgnore},
		// ...but TRANSFER is product-independent (it carries user lists only).
		{"TRANSFER", "", ActionTransfer},
	}
	for _, c := range cases {
		got := Classify(Event{Type: c.typ, ProductID: c.prod})
		if got != c.want {
			t.Errorf("Classify(%s, %q) = %v, want %v", c.typ, c.prod, got, c.want)
		}
	}
}

func TestValidBearerFailsClosed(t *testing.T) {
	// An unset configured token must reject everything, not accept everything.
	if ValidBearer("Bearer anything", "") {
		t.Error("empty configured token accepted a request — webhook is wide open")
	}
	if ValidBearer("", "secret") {
		t.Error("empty header accepted")
	}
	if ValidBearer("secret", "secret") {
		t.Error("missing 'Bearer ' prefix accepted")
	}
	if ValidBearer("Bearer wrong", "secret") {
		t.Error("wrong token accepted")
	}
	if !ValidBearer("Bearer secret", "secret") {
		t.Error("correct token rejected")
	}
}

func TestParseRealWebhookShape(t *testing.T) {
	body := []byte(`{"api_version":"1.0","event":{
		"id":"evt_123","type":"INITIAL_PURCHASE",
		"app_user_id":"5f1b8c1e-0000-4000-8000-000000000001",
		"product_id":"bytebox_premium_yearly:base",
		"store":"PLAY_STORE","environment":"SANDBOX",
		"entitlement_ids":["premium"],
		"purchased_at_ms":1785700000000,"expiration_at_ms":1817236000000,
		"event_timestamp_ms":1785700001000}}`)
	ev, err := Parse(body)
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if ev.ID != "evt_123" || ev.Type != "INITIAL_PURCHASE" {
		t.Fatalf("bad parse: %+v", ev)
	}
	if PlanFor(ev.ProductID) != PlanPremium {
		t.Error("live-shaped Play product did not map to premium")
	}
	if !ev.Sandbox() {
		t.Error("SANDBOX environment not detected — licensed-tester purchases would be misrouted")
	}
	if ev.NormalizedStore() != "play_store" {
		t.Errorf("NormalizedStore = %q", ev.NormalizedStore())
	}
	if ev.Expiry() == nil {
		t.Error("expiry not parsed")
	}
	if ev.EventTime().UnixMilli() != 1785700001000 {
		t.Errorf("EventTime = %v", ev.EventTime())
	}
}

func TestEventTimeFallsBack(t *testing.T) {
	ev := Event{PurchasedAtMS: 1785700000000}
	if ev.EventTime().UnixMilli() != 1785700000000 {
		t.Error("EventTime did not fall back to purchased_at_ms")
	}
	if (Event{}).EventTime().IsZero() {
		t.Error("EventTime must never be zero — it is the out-of-order guard")
	}
}

func TestTransferCarriesUserLists(t *testing.T) {
	body := []byte(`{"event":{"id":"e1","type":"TRANSFER",
		"transferred_from":["a"],"transferred_to":["b"]}}`)
	var ev Event
	{
		parsed, err := Parse(body)
		if err != nil {
			t.Fatal(err)
		}
		ev = parsed
	}
	if len(ev.TransferredFrom) != 1 || len(ev.TransferredTo) != 1 {
		t.Fatalf("transfer lists not parsed: %+v", ev)
	}
	if Classify(ev) != ActionTransfer {
		t.Error("TRANSFER must not be ignored — both accounts would keep premium")
	}
}

func TestEventJSONRoundTripIgnoresUnknownFields(t *testing.T) {
	// RevenueCat adds fields over time; unknown ones must not break parsing.
	body := []byte(`{"event":{"id":"e","type":"RENEWAL","product_id":"bytebox_premium_weekly:base","brand_new_field":{"x":1}}}`)
	if _, err := Parse(body); err != nil {
		t.Fatalf("unknown field broke parsing: %v", err)
	}
	var probe map[string]any
	if err := json.Unmarshal(body, &probe); err != nil {
		t.Fatal(err)
	}
}
