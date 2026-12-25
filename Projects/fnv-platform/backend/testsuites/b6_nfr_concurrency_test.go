package testsuites

import (
	"fmt"
	"net/http"
	"sync"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
)

// TestNFR11ConcurrentKhata — TC-NFR-11 (FR-NFR-17).
//
// Target: fire ~50 parallel stock-in confirmations and khata payments against
// the SAME item + vendor + store, then recompute the vendor balance from raw
// ledger entries and assert final balance == sum of entries exactly — no lost
// updates, no races.
//
// This exercises the concurrency guarantee at the HTTP layer (auth → RLS
// transaction → idempotency middleware → handler → kernel ledger row-lock),
// which is where the test plan aims ("via script"). A separate unit test,
// ledger.TestConcurrentPostingsSerialize, already proves the ledger primitive
// serialises 50 parallel Post() calls; this test proves the same holds through
// the full request stack under real contention on one khata account.
//
// Each stock-in confirm posts a +credit (qty*rate); each payment posts a
// -debit. If any posting were lost to a race, Σ(entries) would drift from the
// cached balance and from the closed-form expected total — all three are
// asserted equal.
func TestNFR11ConcurrentKhata(t *testing.T) {
	e := newEnv(t)
	appleID, _, blinkit := e.seedCatalog(t)
	_ = blinkit
	day := "2026-07-16"

	// One vendor whose khata is the single contended account.
	_, body := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors",
		map[string]any{"name": "Contended Vendor", "type": "mandi", "phone": "9500000099"}, "")
	vendorID := body["id"].(string)

	// Split 50 concurrent operations: 30 stock-in confirms (+credit) and
	// 20 payments (-debit), all against the one vendor account.
	const nConfirms = 30
	const nPayments = 20

	// Pre-create the 30 draft stock-ins serially (creation isn't the thing under
	// test — the CONFIRM posting is). Each is 10 kg @ 30 = 300 credit.
	const qty = 10
	const rate = 30
	const perCredit = qty * rate // 300
	confirmPaths := make([]string, 0, nConfirms)
	for i := 0; i < nConfirms; i++ {
		rec, b := e.call(t, rbac.RoleSupervisor, http.MethodPost, "/stock-ins", map[string]any{
			"fulfilmentDate": day, "vendorId": vendorID, "itemId": appleID,
			"netQty": fmt.Sprintf("%d", qty), "rate": fmt.Sprintf("%d", rate),
		}, "")
		if rec.Code != http.StatusCreated {
			t.Fatalf("seed stock-in %d: %d %s", i, rec.Code, rec.Body.String())
		}
		// Request #6: gated before the concurrent confirms, since the gate is
		// serialised by its own FOR UPDATE and is not what this test measures.
		e.gateForTest(t, b["id"].(string))
		confirmPaths = append(confirmPaths, "/stock-ins/"+b["id"].(string)+"/confirm")
	}

	// Each payment is 50 by UPI → -50 debit.
	const perPayment = 50

	// Fire everything in parallel. env.call is safe for concurrent use: it only
	// reads e.tokens/e.handler and builds a fresh request + recorder + a unique
	// idempotency key per call.
	var wg sync.WaitGroup
	errs := make(chan string, nConfirms+nPayments)

	for i := 0; i < nConfirms; i++ {
		wg.Add(1)
		go func(path string) {
			defer wg.Done()
			rec, _ := e.call(t, rbac.RoleSupervisor, http.MethodPost, path, nil, "")
			if rec.Code != http.StatusOK {
				errs <- fmt.Sprintf("confirm %s -> %d", path, rec.Code)
			}
		}(confirmPaths[i])
	}
	for i := 0; i < nPayments; i++ {
		wg.Add(1)
		go func(n int) {
			defer wg.Done()
			rec, _ := e.call(t, rbac.RoleAdmin, http.MethodPost, "/vendors/"+vendorID+"/payments", map[string]any{
				"amount": fmt.Sprintf("%d", perPayment), "mode": "upi",
				"reference": fmt.Sprintf("UTR-%03d", n),
			}, "")
			if rec.Code != http.StatusCreated {
				errs <- fmt.Sprintf("payment %d -> %d", n, rec.Code)
			}
		}(i)
	}
	wg.Wait()
	close(errs)
	for msg := range errs {
		t.Fatalf("concurrent op failed: %s", msg)
	}

	// Expected closed-form balance: 30*300 - 20*50 = 9000 - 1000 = 8000.
	expected := nConfirms*perCredit - nPayments*perPayment

	// 1) The khata book (which reads cached_balance) must equal expected.
	_, book := e.call(t, rbac.RoleAdmin, http.MethodGet, "/vendors/"+vendorID+"/khata", nil, "")
	gotBalance := book["balance"].(string)
	entries := book["entries"].([]any)

	// 2) Recompute from raw entries returned by the API (running-balance last row)
	//    and count them: must be exactly nConfirms + nPayments postings.
	if len(entries) != nConfirms+nPayments {
		t.Fatalf("entry count = %d, want %d (a lost/duplicated posting)", len(entries), nConfirms+nPayments)
	}
	last := entries[len(entries)-1].(map[string]any)
	runningLast := last["runningBalance"].(string)

	t.Logf("TC-NFR-11: %d confirms + %d payments concurrently; balance=%s running-last=%s expected=%d entries=%d",
		nConfirms, nPayments, gotBalance, runningLast, expected, len(entries))

	if !numEq(gotBalance, expected) {
		t.Fatalf("cached balance = %s, want %d (lost update)", gotBalance, expected)
	}
	if !numEq(runningLast, expected) {
		t.Fatalf("running balance from entries = %s, want %d", runningLast, expected)
	}

	// 3) Cross-check the raw Σ(entries) via the ledger sum the API exposes:
	//    every entry's delta must sum to the cached balance (reproducible-from-
	//    entries invariant). Sum the deltas the API returned.
	sum := 0
	for _, ent := range entries {
		m := ent.(map[string]any)
		d, ok := parseIntDelta(m["delta"].(string))
		if !ok {
			t.Fatalf("non-integer delta in test data: %v", m["delta"])
		}
		sum += d
	}
	if sum != expected {
		t.Fatalf("Σ(entry deltas) = %d, want %d (no lost updates allowed)", sum, expected)
	}
}

// numEq compares a decimal-string balance (e.g. "8000" or "8000.000") to an int.
func numEq(s string, want int) bool {
	v, ok := parseIntDelta(s)
	return ok && v == want
}

// parseIntDelta parses an integer-valued decimal string like "300", "-50",
// or "8000.000" into an int. Returns false if it has a non-zero fraction.
func parseIntDelta(s string) (int, bool) {
	neg := false
	i := 0
	if len(s) > 0 && (s[0] == '-' || s[0] == '+') {
		neg = s[0] == '-'
		i = 1
	}
	whole := 0
	sawDigit := false
	for ; i < len(s); i++ {
		c := s[i]
		if c == '.' {
			// Fraction must be all zeros for an integer value.
			for j := i + 1; j < len(s); j++ {
				if s[j] != '0' {
					return 0, false
				}
			}
			break
		}
		if c < '0' || c > '9' {
			return 0, false
		}
		whole = whole*10 + int(c-'0')
		sawDigit = true
	}
	if !sawDigit {
		return 0, false
	}
	if neg {
		whole = -whole
	}
	return whole, true
}
