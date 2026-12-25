package dsp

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

func sum(xs []dec.D) dec.D {
	total := dec.Zero
	for _, x := range xs {
		total = total.Add(x)
	}
	return total
}

// The invariant the ledger depends on: the reduced parts sum to EXACTLY what
// ships, so the packed-stock debit matches what leaves the building. A rounding
// drift here would either strand stock or drive the P account negative.
func TestProportionalSplitSumsToShipExactly(t *testing.T) {
	cases := []struct {
		name    string
		qtys    []string
		claimed string
		ship    string
	}{
		// The real trip-241 case: 0.6 claimed across 3 stores, 0.5 packed.
		{"apple 241", []string{"0.417", "0.100", "0.083"}, "0.600", "0.500"},
		// Thirds that do not divide cleanly.
		{"awkward thirds", []string{"10", "10", "10"}, "30", "20"},
		{"one store", []string{"9"}, "9", "4"},
		{"tiny shortfall", []string{"58.989", "21.061", "9.950"}, "90", "89.5"},
	}
	for _, c := range cases {
		qtys := make([]dec.D, len(c.qtys))
		for i, q := range c.qtys {
			qtys[i] = d(t, q)
		}
		out := proportionalSplit(qtys, d(t, c.claimed), d(t, c.ship))
		if got := dec.Qty(sum(out)); got.Cmp(d(t, c.ship)) != 0 {
			t.Errorf("%s: parts sum to %s, want exactly %s (%v)", c.name, got, c.ship, out)
		}
		for i, o := range out {
			if o.IsNegative() {
				t.Errorf("%s: line %d went negative: %s", c.name, i, o)
			}
			if o.Cmp(qtys[i]) > 0 {
				t.Errorf("%s: line %d grew from %s to %s", c.name, i, qtys[i], o)
			}
		}
	}
}

// A fully-covered trip must pass through untouched — ship == claimed means no
// reduction at all.
func TestProportionalSplitNoOpWhenFullyCovered(t *testing.T) {
	qtys := []dec.D{d(t, "5"), d(t, "3")}
	out := proportionalSplit(qtys, d(t, "8"), d(t, "8"))
	if out[0].Cmp(d(t, "5")) != 0 || out[1].Cmp(d(t, "3")) != 0 {
		t.Fatalf("full coverage changed the lines: %v", out)
	}
}

// Nothing packed → every line is zeroed, and the sum is zero.
func TestProportionalSplitZeroShip(t *testing.T) {
	qtys := []dec.D{d(t, "4"), d(t, "6")}
	out := proportionalSplit(qtys, d(t, "10"), dec.Zero)
	if !sum(out).IsZero() {
		t.Fatalf("zero ship should zero all lines, got %v", out)
	}
}

// Roughly proportional: each store keeps its share of the total, so no single
// store silently absorbs the whole cut.
func TestProportionalSplitIsFair(t *testing.T) {
	// 100 claimed, 50 ships → everyone at ~half.
	out := proportionalSplit([]dec.D{d(t, "60"), d(t, "40")}, d(t, "100"), d(t, "50"))
	// 60→30, 40→20 (exact halves here).
	if out[0].Cmp(d(t, "30")) != 0 || out[1].Cmp(d(t, "20")) != 0 {
		t.Fatalf("unfair split: %v", out)
	}
}
