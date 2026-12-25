package pck

import (
	"testing"

	"github.com/google/uuid"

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

func total(lines []generatedLine) dec.D {
	sum := dec.Zero
	for _, l := range lines {
		sum = sum.Add(l.Qty)
	}
	return sum
}

// With enough stock every store gets exactly what it asked for — the generator
// must not "spread" plentiful stock and leave shops short for no reason.
func TestAllocateFullySuppliesWhenStockIsAmple(t *testing.T) {
	item := uuid.New()
	a, b, c := uuid.New(), uuid.New(), uuid.New()
	byStore := map[uuid.UUID]dec.D{a: d(t, "10"), b: d(t, "20"), c: d(t, "30")}

	got := allocate(item, "A", byStore, d(t, "100"), false, nil)
	if len(got) != 3 {
		t.Fatalf("want a line per store, got %d", len(got))
	}
	if total(got).Cmp(d(t, "60")) != 0 {
		t.Fatalf("total = %s, want 60 (demand, not the full 100 available)", total(got))
	}
	for _, l := range got {
		if l.Qty.Cmp(byStore[l.StoreID]) != 0 {
			t.Errorf("store %s got %s, wanted %s", l.StoreID, l.Qty, byStore[l.StoreID])
		}
	}
}

// The case that matters on a short day: 60 wanted, 30 available. Every store is
// cut to the same fraction, and the parts sum to exactly what exists — no
// phantom stock, and no store silently getting nothing.
func TestAllocateSharesShortStockProportionally(t *testing.T) {
	item := uuid.New()
	a, b, c := uuid.New(), uuid.New(), uuid.New()
	byStore := map[uuid.UUID]dec.D{a: d(t, "10"), b: d(t, "20"), c: d(t, "30")}

	got := allocate(item, "A", byStore, d(t, "30"), false, nil)
	if total(got).Cmp(d(t, "30")) != 0 {
		t.Fatalf("total = %s, want exactly the 30 available", total(got))
	}
	if len(got) != 3 {
		t.Fatalf("every store should still be served something, got %d lines", len(got))
	}
	for _, l := range got {
		want := byStore[l.StoreID]
		if l.Qty.Cmp(want) > 0 {
			t.Errorf("store %s got %s, more than it asked for (%s)", l.StoreID, l.Qty, want)
		}
		if !l.Qty.IsPositive() {
			t.Errorf("store %s got a non-positive allotment %s", l.StoreID, l.Qty)
		}
	}
}

// Rounding must never invent stock. Three stores splitting 10 cannot sum to
// 10.001 — the ledger would reject the pack that followed.
func TestAllocateNeverExceedsAvailable(t *testing.T) {
	item := uuid.New()
	byStore := map[uuid.UUID]dec.D{}
	for i := 0; i < 3; i++ {
		byStore[uuid.New()] = d(t, "10")
	}
	got := allocate(item, "A", byStore, d(t, "10"), false, nil)
	if total(got).Cmp(d(t, "10")) > 0 {
		t.Fatalf("allocated %s from only 10 available", total(got))
	}
}

func TestAllocateSkipsWhenNothingAvailable(t *testing.T) {
	item := uuid.New()
	byStore := map[uuid.UUID]dec.D{uuid.New(): d(t, "5")}
	if got := allocate(item, "A", byStore, dec.Zero, false, nil); len(got) != 0 {
		t.Fatalf("no stock must produce no lines, got %d", len(got))
	}
}

// A re-run must produce the same plan, or pressing the button twice quietly
// reshuffles which shop is short.
func TestAllocateIsDeterministic(t *testing.T) {
	item := uuid.New()
	byStore := map[uuid.UUID]dec.D{}
	for i := 0; i < 5; i++ {
		byStore[uuid.New()] = d(t, "7")
	}
	first := allocate(item, "A", byStore, d(t, "20"), false, nil)
	for i := 0; i < 5; i++ {
		again := allocate(item, "A", byStore, d(t, "20"), false, nil)
		if len(again) != len(first) {
			t.Fatalf("run %d produced %d lines, first produced %d", i, len(again), len(first))
		}
		for j := range first {
			if again[j].StoreID != first[j].StoreID || again[j].Qty.Cmp(first[j].Qty) != 0 {
				t.Fatalf("run %d differs at line %d: %v vs %v", i, j, again[j], first[j])
			}
		}
	}
}

/* ------------------------------------------------------------------ */
/* Counted items — whole units only                                   */
/* ------------------------------------------------------------------ */

// The bug this guards: 30 avocados shared across 10 stores by demand share
// produced targets of 0.94, 1.88, 3.75, 5.63 pieces. A packer cannot pack
// 0.94 of an avocado, and the number reached the board as if they could.
func TestAllocateCountedItemGivesWholeUnitsOnly(t *testing.T) {
	item := uuid.New()
	byStore := map[uuid.UUID]dec.D{}
	// Ten stores wanting 32 pieces between them, only 30 to give.
	for _, want := range []string{"1", "2", "4", "5", "2", "6", "2", "1", "6", "3"} {
		byStore[uuid.New()] = d(t, want)
	}
	got := allocate(item, "A", byStore, d(t, "30"), true, nil)
	for _, l := range got {
		if !l.Qty.IsInteger() {
			t.Errorf("store %s got %s pieces — a counted item cannot be split", l.StoreID, l.Qty)
		}
	}
	if total(got).Cmp(d(t, "30")) != 0 {
		t.Fatalf("total = %s, want exactly the 30 available", total(got))
	}
}

// Whole-unit rounding must not quietly conjure or lose stock: the parts still
// sum to what exists. Swept across many splits because the failure is a single
// leftover unit that only appears at certain ratios.
func TestAllocateCountedConservesTheStock(t *testing.T) {
	for _, avail := range []string{"1", "7", "13", "29", "30", "97", "100"} {
		byStore := map[uuid.UUID]dec.D{}
		demand := dec.Zero
		for _, want := range []string{"3", "7", "11", "13", "17", "19"} {
			byStore[uuid.New()] = d(t, want)
			demand = demand.Add(d(t, want))
		}
		got := allocate(uuid.New(), "A", byStore, d(t, avail), true, nil)
		// Ample stock serves the whole order; short stock is distributed in
		// full. Either way nothing is invented and nothing evaporates.
		expect := d(t, avail)
		if expect.Cmp(demand) > 0 {
			expect = demand
		}
		if total(got).Cmp(expect) != 0 {
			t.Errorf("avail %s: allocated %s, want %s — stock invented or lost",
				avail, total(got), expect)
		}
		for _, l := range got {
			if !l.Qty.IsInteger() {
				t.Errorf("avail %s: fractional allotment %s", avail, l.Qty)
			}
		}
	}
}

// Rounding up must never push a store past what it actually ordered — that
// would ship produce nobody asked for while another store goes short.
func TestAllocateCountedNeverExceedsDemand(t *testing.T) {
	item := uuid.New()
	byStore := map[uuid.UUID]dec.D{}
	for _, want := range []string{"1", "1", "1", "20"} {
		byStore[uuid.New()] = d(t, want)
	}
	got := allocate(item, "A", byStore, d(t, "22"), true, nil)
	for _, l := range got {
		if l.Qty.Cmp(byStore[l.StoreID]) > 0 {
			t.Errorf("store %s got %s, more than the %s it ordered",
				l.StoreID, l.Qty, byStore[l.StoreID])
		}
	}
}

// Fewer units than stores: the units go somewhere rather than everyone getting
// a rounded-down zero and the stock sitting unpacked.
func TestAllocateCountedFewerUnitsThanStores(t *testing.T) {
	item := uuid.New()
	byStore := map[uuid.UUID]dec.D{}
	for i := 0; i < 10; i++ {
		byStore[uuid.New()] = d(t, "5")
	}
	got := allocate(item, "A", byStore, d(t, "3"), true, nil)
	if total(got).Cmp(d(t, "3")) != 0 {
		t.Fatalf("total = %s, want all 3 units placed", total(got))
	}
	if len(got) != 3 {
		t.Fatalf("want 3 stores served one each, got %d lines", len(got))
	}
}

// Stock that is itself fractional (a mistyped item, a legacy row) cannot make
// a counted allotment fractional — the part unit is simply not packable.
func TestAllocateCountedIgnoresPartUnitsOfStock(t *testing.T) {
	item := uuid.New()
	byStore := map[uuid.UUID]dec.D{uuid.New(): d(t, "10"), uuid.New(): d(t, "10")}
	got := allocate(item, "A", byStore, d(t, "7.6"), true, nil)
	if total(got).Cmp(d(t, "7")) != 0 {
		t.Fatalf("total = %s, want 7 — the 0.6 of a piece cannot be packed", total(got))
	}
}

// A re-run must place the leftover units on the same stores, or pressing the
// button twice reshuffles which shop is one short.
func TestAllocateCountedIsDeterministic(t *testing.T) {
	item := uuid.New()
	byStore := map[uuid.UUID]dec.D{}
	for i := 0; i < 7; i++ {
		byStore[uuid.New()] = d(t, "7")
	}
	first := allocate(item, "A", byStore, d(t, "20"), true, nil)
	for i := 0; i < 5; i++ {
		again := allocate(item, "A", byStore, d(t, "20"), true, nil)
		if len(again) != len(first) {
			t.Fatalf("run %d produced %d lines, first produced %d", i, len(again), len(first))
		}
		for j := range first {
			if again[j].StoreID != first[j].StoreID || again[j].Qty.Cmp(first[j].Qty) != 0 {
				t.Fatalf("run %d differs at line %d: %v vs %v", i, j, again[j], first[j])
			}
		}
	}
}

// Weighed items must keep their exact share — this fix must not round tomatoes
// to whole kilos.
func TestAllocateWeighedItemKeepsFractions(t *testing.T) {
	item := uuid.New()
	byStore := map[uuid.UUID]dec.D{}
	for _, want := range []string{"10", "20", "30"} {
		byStore[uuid.New()] = d(t, want)
	}
	got := allocate(item, "A", byStore, d(t, "25"), false, nil)
	fractional := false
	for _, l := range got {
		if !l.Qty.IsInteger() {
			fractional = true
		}
	}
	if !fractional {
		t.Fatal("a weighed item was rounded to whole units — kg must keep its fraction")
	}
	if total(got).Cmp(d(t, "25")) != 0 {
		t.Fatalf("total = %s, want 25", total(got))
	}
}

/* ------------------------------------------------------------------ */
/* Weighed items sold in FIXED PACKS — whole packs only               */
/* ------------------------------------------------------------------ */

// Spotted on the packing screen: "Baby Potato 500 gm — Target: 0.909 kg".
//
// The item is stocked in kg, which is divisible, so the counted-item rule did
// not apply and short stock was shared proportionally. But the store is handed
// 500 g PACKS, and 0.909 kg is 1.82 packs. Divisibility of the stock was never
// the question — indivisibility of what the customer receives is.
//
// Real numbers from 2026-08-08: three stores ordered 11, 2 and 31 packs
// (5.5 + 1.0 + 15.5 = 22 kg) against 20 kg of grade A.
func TestAllocatePackedItemGivesWholePacksOnly(t *testing.T) {
	item := uuid.New()
	sarvodya, satpula, bharhut := uuid.New(), uuid.New(), uuid.New()
	byStore := map[uuid.UUID]dec.D{
		sarvodya: d(t, "5.5"), satpula: d(t, "1"), bharhut: d(t, "15.5"),
	}
	pack := d(t, "0.5")
	steps := map[uuid.UUID]dec.D{sarvodya: pack, satpula: pack, bharhut: pack}

	got := allocate(item, "A", byStore, d(t, "20"), false, steps)

	for _, l := range got {
		packs := l.Qty.Div(pack)
		if !packs.IsInteger() {
			t.Errorf("store %s got %s kg = %s packs — a 500 g pack cannot be split",
				l.StoreID, l.Qty, packs)
		}
	}
	if total(got).Cmp(d(t, "20")) > 0 {
		t.Errorf("allocated %s from 20 kg available", total(got))
	}
}

// Whole packs must not invent or lose stock either, across many short ratios.
func TestAllocatePackedConservesStockInWholePacks(t *testing.T) {
	pack := d(t, "0.25")
	for _, avail := range []string{"0.25", "1", "2.75", "5", "9.5"} {
		byStore := map[uuid.UUID]dec.D{}
		steps := map[uuid.UUID]dec.D{}
		for _, want := range []string{"2.5", "1.75", "4", "3.25"} {
			s := uuid.New()
			byStore[s] = d(t, want)
			steps[s] = pack
		}
		got := allocate(uuid.New(), "A", byStore, d(t, avail), false, steps)
		for _, l := range got {
			if !l.Qty.Div(pack).IsInteger() {
				t.Errorf("avail %s: %s is not a whole number of 250 g packs", avail, l.Qty)
			}
		}
		if total(got).Cmp(d(t, avail)) > 0 {
			t.Errorf("avail %s: allocated %s — more than exists", avail, total(got))
		}
	}
}

// Two marketplaces, two pack sizes, one item. Each store must land on a whole
// multiple of ITS OWN pack, which is why the step is per store and not per item.
func TestAllocateHandlesDifferentPackSizesPerStore(t *testing.T) {
	item := uuid.New()
	big, small := uuid.New(), uuid.New()
	byStore := map[uuid.UUID]dec.D{big: d(t, "5"), small: d(t, "5")}
	steps := map[uuid.UUID]dec.D{big: d(t, "0.5"), small: d(t, "0.25")}

	got := allocate(item, "A", byStore, d(t, "6"), false, steps)
	for _, l := range got {
		if !l.Qty.Div(steps[l.StoreID]).IsInteger() {
			t.Errorf("store %s got %s, not a whole multiple of its own pack %s",
				l.StoreID, l.Qty, steps[l.StoreID])
		}
	}
}

// A genuinely loose item — no pack size anywhere — must still get the exact
// proportional share. This fix must not round tomatoes to whole kilos.
func TestAllocateLooseItemKeepsItsFraction(t *testing.T) {
	item := uuid.New()
	byStore := map[uuid.UUID]dec.D{}
	for _, want := range []string{"10", "20", "30"} {
		byStore[uuid.New()] = d(t, want)
	}
	got := allocate(item, "A", byStore, d(t, "25"), false, nil)
	fractional := false
	for _, l := range got {
		if !l.Qty.IsInteger() {
			fractional = true
		}
	}
	if !fractional {
		t.Fatal("a loose weighed item was rounded — kg must keep its fraction")
	}
	if total(got).Cmp(d(t, "25")) != 0 {
		t.Fatalf("total = %s, want 25", total(got))
	}
}
