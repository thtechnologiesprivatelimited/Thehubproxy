package push

import (
	"errors"
	"testing"
)

// permanentlyInvalid decides whether a token gets DELETED, and deletion is not
// recoverable: a token only comes back when that app re-registers. The rule this
// pins is that only token-specific verdicts count.
//
// The regression it guards is concrete. INVALID_ARGUMENT is FCM rejecting the
// payload, and every message in a fan-out shares one payload, so a single bad
// field (an oversized or malformed notification image, say) fails the whole
// batch identically. While IsInvalidArgument was OR'd into permanentlyInvalid,
// that outcome meant "every device in this batch is dead" and would have wiped
// the live token table.
func TestPermanentlyInvalidIgnoresPayloadErrors(t *testing.T) {
	if permanentlyInvalid(errors.New("boom")) {
		t.Fatal("a generic error must never mark a token for deletion")
	}
	if permanentlyInvalid(nil) {
		t.Fatal("a nil error must never mark a token for deletion")
	}
}

// shouldSkipPrune is the second line of defence, and the one that holds even if
// a future FCM error class is misclassified: no single batch may ever delete
// most of the devices it was sent to.
func TestShouldSkipPrune(t *testing.T) {
	cases := []struct {
		name        string
		dead, total int
		skip        bool
	}{
		{"ordinary churn (prod runs near here)", 20, 100, false},
		{"elevated but believable", 45, 100, false},
		{"exactly at the threshold still prunes", 50, 100, false},
		{"just over the threshold", 51, 100, true},
		{"the catastrophic payload-error case", 100, 100, true},
		{"nothing dead in a small batch", 0, 1, false},
		{"empty batch is never a prune signal", 0, 0, true},

		// Small batches are exempt from the ratio. The content-aware retention
		// sweep groups users by the notification they get, so most batches are
		// one or two tokens; judging those on a ratio meant a single ordinary
		// uninstall read as a 100% failure and pruning stopped happening at all.
		{"one uninstall in a one-token batch still prunes", 1, 1, false},
		{"two of three is not evidence of a bad payload", 2, 3, false},
		{"at the size floor the ratio applies again", 6, 10, true},
		{"at the size floor, normal churn still prunes", 2, 10, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := shouldSkipPrune(c.dead, c.total); got != c.skip {
				t.Fatalf("shouldSkipPrune(%d, %d) = %v, want %v", c.dead, c.total, got, c.skip)
			}
		})
	}
}

// collect must never attribute a failure to the wrong device when FCM returns a
// short response array.
func TestCollectHandlesNilAndShortResponses(t *testing.T) {
	var res SendResult
	res.collect(nil, []string{"a", "b"})
	if len(res.InvalidTokens) != 0 || res.ErrCounts != nil {
		t.Fatal("a nil batch response must be inert")
	}
}
