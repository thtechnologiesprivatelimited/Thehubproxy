package pur

import (
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
)

func d(s string) dec.D { return dec.MustNew(s) }

func sum(xs []dec.D) dec.D {
	t := dec.Zero
	for _, x := range xs {
		t = t.Add(x)
	}
	return t
}

// The case from the buying floor: 10 kg bought against 6 + 4 of demand.
func TestBuyingExactlyWhatWasAskedForSplitsExactly(t *testing.T) {
	got := splitByWeights(d("10"), []dec.D{d("6"), d("4")}, false)
	if len(got) != 2 || got[0].String() != "6" || got[1].String() != "4" {
		t.Fatalf("want 6 and 4, got %v", got)
	}
}

// Whatever else it does, it must never create or destroy produce.
func TestThePartsAlwaysSumToWhatWasBought(t *testing.T) {
	cases := []struct {
		total   string
		weights []string
		whole   bool
	}{
		{"10", []string{"6", "4"}, false},
		{"12.5", []string{"6", "4"}, false},
		{"7", []string{"1", "1", "1"}, false},
		{"7", []string{"1", "1", "1"}, true},
		{"10", []string{"3", "3", "4"}, true},
		{"1", []string{"5", "5"}, true},
		{"100", []string{"1", "0", "2"}, false},
		{"9.6", []string{"2", "7"}, true},
	}
	for _, c := range cases {
		ws := make([]dec.D, len(c.weights))
		for i, w := range c.weights {
			ws[i] = d(w)
		}
		got := splitByWeights(d(c.total), ws, c.whole)
		if s := sum(got); s.Cmp(d(c.total)) != 0 {
			t.Errorf("total=%s weights=%v whole=%v: parts sum to %s, want %s (parts %v)",
				c.total, c.weights, c.whole, s, c.total, got)
		}
	}
}

// Half an avocado is not a thing. A counted unit must split into whole ones.
func TestCountedUnitsSplitIntoWholeNumbers(t *testing.T) {
	got := splitByWeights(d("10"), []dec.D{d("3"), d("4")}, true)
	for i, g := range got {
		if !g.Sub(g.Floor()).IsZero() {
			t.Errorf("part %d is %s — not a whole number of things", i, g)
		}
	}
	if s := sum(got); s.String() != "10" {
		t.Errorf("parts sum to %s, want 10", s)
	}
}

// Buying more than the day needs is normal. It must not be refused, and must
// not all land on whichever SKU happens to be first.
func TestExcessAboveDemandIsStillDistributed(t *testing.T) {
	got := splitByWeights(d("20"), []dec.D{d("6"), d("4")}, false)
	if s := sum(got); s.String() != "20" {
		t.Fatalf("parts sum to %s, want 20", s)
	}
	if !got[0].IsPositive() || !got[1].IsPositive() {
		t.Errorf("both SKUs should receive some of it, got %v", got)
	}
	if got[0].Cmp(got[1]) <= 0 {
		t.Errorf("the SKU needing more should receive more, got %v", got)
	}
}

// Everything already bought: the weights say nothing, so an even split beats
// piling it on the first row.
func TestWithNothingStillNeededItSplitsEvenly(t *testing.T) {
	got := splitByWeights(d("8"), []dec.D{dec.Zero, dec.Zero}, false)
	if len(got) != 2 || got[0].Cmp(got[1]) != 0 {
		t.Fatalf("want an even split, got %v", got)
	}
	if s := sum(got); s.String() != "8" {
		t.Errorf("parts sum to %s, want 8", s)
	}
}

// A member that needs nothing while others do should not be handed stock.
func TestASkuThatNeedsNothingGetsNothing(t *testing.T) {
	got := splitByWeights(d("10"), []dec.D{d("10"), dec.Zero}, false)
	if !got[1].IsZero() {
		t.Errorf("the satisfied SKU should get nothing, got %s", got[1])
	}
	if got[0].String() != "10" {
		t.Errorf("all of it should go to the SKU that needs it, got %s", got[0])
	}
}

// Refusing beats guessing when there is nothing to go on.
func TestNoMembersOrNoQuantityIsRefused(t *testing.T) {
	if got := splitByWeights(d("10"), nil, false); got != nil {
		t.Errorf("no members should refuse, got %v", got)
	}
	if got := splitByWeights(dec.Zero, []dec.D{d("1")}, false); got != nil {
		t.Errorf("nothing bought should refuse, got %v", got)
	}
}
