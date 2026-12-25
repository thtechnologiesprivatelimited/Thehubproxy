package seg

import (
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
)

func d(t *testing.T, s string) dec.D {
	t.Helper()
	v, err := dec.New(s)
	if err != nil {
		t.Fatalf("bad decimal %q: %v", s, err)
	}
	return v
}

// The arithmetic behind ADR 0005's confirm guard: free = P − reservedByOthers
// + ownPrior.
func TestUnreserved(t *testing.T) {
	cases := []struct {
		name     string
		p        string
		others   string
		ownPrior string
		want     string
	}{
		// Nothing reserved yet: all of P is free.
		{"fresh line", "10", "0", "0", "10"},
		// Another store already holds 6 of 10 → 4 free.
		{"partly claimed", "10", "6", "0", "4"},
		// Re-confirming a line that already holds 3: its own 3 is credited back,
		// so with 6 held by others it still sees 10−6+3 = 7 to work within.
		{"re-confirm own", "10", "6", "3", "7"},
		// Fully claimed by others: nothing free.
		{"exhausted", "10", "10", "0", "0"},
		// Over-committed history (the 241 shape): others hold more than P, so a
		// fresh line sees negative headroom and any positive ask is refused.
		{"over-committed", "0.5", "0.6", "0", "-0.1"},
		// Fractional packed weights stay exact to grams.
		{"fractional", "8.276", "1.276", "0", "7"},
	}
	for _, c := range cases {
		got := dec.Qty(unreserved(d(t, c.p), d(t, c.others), d(t, c.ownPrior)))
		if got.Cmp(d(t, c.want)) != 0 {
			t.Errorf("%s: unreserved = %s, want %s", c.name, got, c.want)
		}
	}
}

// The guard compares the requested confirm against `free`; these pin the
// boundary so an exact fit passes and one gram over fails.
func TestUnreservedBoundary(t *testing.T) {
	free := unreserved(d(t, "5"), d(t, "2"), dec.Zero) // 3 free
	if d(t, "3").GreaterThan(free) {
		t.Error("an exact fit (3) must be allowed")
	}
	if !d(t, "3.001").GreaterThan(free) {
		t.Error("one gram over (3.001) must be refused")
	}
}
