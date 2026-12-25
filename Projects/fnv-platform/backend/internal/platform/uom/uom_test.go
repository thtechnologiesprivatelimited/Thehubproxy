package uom

import "testing"

func TestCountedUnitsCannotBeSplit(t *testing.T) {
	// Every unit the admin's conversion picker offers as a container must be
	// here, or the picker quietly promises something the allocator will split.
	for _, u := range []string{"piece", "Pieces", " PACK ", "unit", "dozen", "tray", "crate", "box",
		"punnet", "Punnets", " PUNNET "} {
		if !IsCounted(u) {
			t.Errorf("%q should be counted — quantities in it must be whole", u)
		}
	}
}

func TestWeighedUnitsKeepTheirFractions(t *testing.T) {
	// The dangerous direction: calling kg counted would round real weights to
	// whole kilos and lose stock on every allocation.
	// "gram" and "kg" are offered by the same picker and must stay divisible.
	for _, u := range []string{"kg", "g", "gram", "grams", "litre", "ml", "", "quintal"} {
		if IsCounted(u) {
			t.Errorf("%q must not be counted — 0.5 of it is a real quantity", u)
		}
	}
}
