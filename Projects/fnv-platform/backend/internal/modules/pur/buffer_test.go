package pur

import (
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
)

// The avocado, with the tenant buffer switched on and the wastage the system
// learned from its own grading. Before: buffer 0, wastage none, buy 27 against
// an order of 32 — five short before anyone picked up a crate.
func TestAvocadoBuyWithBufferAndLearnedWastage(t *testing.T) {
	in := planInput{
		POQty:       dec.MustNew("32"),
		ItemBaseUOM: "piece", // avocado is counted — whole units, so it rounds up
		BufferPct:   dec.MustNew("10"),    // tenant default, now reachable
		Wastage:     dec.MustNew("5.556"), // learned from the 2 rejects in 36
		BufferSrc:   "tenant-default",
		WastageSrc:  "learned",
	}
	got, inputs := computeLine(in, dec.MustNew("5"), "additive")

	t.Logf("gross=%s usable=5 net=%s rounded=%s", inputs.Gross, inputs.Net, got)
	if got.String() != "32" {
		t.Errorf("buy = %s, want 32 — the order is 32 and the buffer must cover the grading loss", got)
	}
}

// A weight item (kg) is bought at the exact fraction the day needs — 100 g of
// bel patra is 0.1 kg, NOT rounded up to a whole kilo. Rounding to whole units
// is only for counted things (a piece cannot be split).
func TestWeightItemNotRoundedToWholeUnit(t *testing.T) {
	in := planInput{POQty: dec.MustNew("0.1"), ItemBaseUOM: "kg", BufferPct: dec.Zero, Wastage: dec.Zero}
	got, inputs := computeLine(in, dec.Zero, "additive")
	if got.String() != "0.1" {
		t.Errorf("buy = %s, want 0.1 (a weight is not rounded up to a whole kg)", got)
	}
	if inputs.Rounding != "none" {
		t.Errorf("rounding = %q, want none for a weight item", inputs.Rounding)
	}
}

// And the regression it replaces: with both at zero the buy is 27, which is
// what reached the buyer.
func TestAvocadoBuyWithoutBufferIsShort(t *testing.T) {
	in := planInput{POQty: dec.MustNew("32"), ItemBaseUOM: "piece", BufferPct: dec.Zero, Wastage: dec.Zero}
	got, _ := computeLine(in, dec.MustNew("5"), "additive")
	if got.String() != "27" {
		t.Fatalf("baseline changed: %s", got)
	}
}
