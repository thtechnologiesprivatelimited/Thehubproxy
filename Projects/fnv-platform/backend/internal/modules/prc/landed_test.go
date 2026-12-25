package prc

import "testing"

func s(v string) *string { return &v }

func base(over func(*row)) row {
	// The worked example from the spreadsheet: base 100/kg, 110 g pack.
	r := row{
		BasePrice: s("100"), PackQty: s("0.11"),
		GradingPct: "30", GradingMode: "pct", VendorMargin: "10", VendorMarginMode: "pct",
		PackagingCost: "1.5", LabourCost: "1", TransitCost: "0.5",
	}
	if over != nil {
		over(&r)
	}
	return r
}

func TestLandedPriceWorkedExample(t *testing.T) {
	// 100 × 0.11 = 11.00
	//        × 1.30 = 14.30   grading is a MARKUP, not a yield loss
	//        × 1.10 = 15.73   vendor margin
	//        + 3.00 = 18.73   packaging + labour + transit
	got, steps := landedPrice(base(nil))
	if got == nil || *got != "18.73" {
		t.Fatalf("landed price = %v, want 18.73", got)
	}
	if len(steps) != 4 {
		t.Fatalf("want the working shown in 4 steps, got %d: %+v", len(steps), steps)
	}
	if steps[1].Value != "14.3" && steps[1].Value != "14.30" {
		t.Errorf("grading step = %s, want 14.30 (a markup) — 15.71 would mean it was treated as a yield loss", steps[1].Value)
	}
}

func TestGradingIsNeverAYieldLoss(t *testing.T) {
	// The distinction that changes every price on the screen. A yield reading
	// divides by 0.70 and gives 15.71; the markup reading multiplies by 1.30.
	got, _ := landedPrice(base(func(r *row) {
		r.VendorMargin = "0"
		r.PackagingCost, r.LabourCost, r.TransitCost = "0", "0", "0"
	}))
	if got == nil || *got != "14.3" {
		t.Fatalf("grading-only price = %v, want 14.30", got)
	}
}

func TestGradingInRupees(t *testing.T) {
	// "30" with the ₹ toggle means ₹30 on the pack, not 30% of it:
	// 11.00 + 30 = 41.00, × 1.10 margin = 45.10, + 3.00 flat = 48.10.
	got, _ := landedPrice(base(func(r *row) { r.GradingMode = "inr" }))
	if got == nil || *got != "48.1" {
		t.Fatalf("flat-grading price = %v, want 48.10", got)
	}
}

func TestVendorMarginInRupees(t *testing.T) {
	// "10" means ₹10 flat, not 10%: 14.30 + 10 + 3 = 27.30.
	got, _ := landedPrice(base(func(r *row) { r.VendorMarginMode = "inr" }))
	if got == nil || *got != "27.3" {
		t.Fatalf("flat-margin price = %v, want 27.30", got)
	}
}

func TestPackSizeDrivesThePrice(t *testing.T) {
	// The pack size is stated on this screen rather than fetched, because an
	// item can sell in several marketplace packs. Whatever is typed, the same
	// costs give a different landed price — so the field has to be editable.
	for _, c := range []struct{ pack, want string }{
		// 100 × pack, × 1.30 grading, × 1.10 margin, + 3.00 flat.
		{"0.100", "17.3"},  // Blinkit:        10.00 → 13.00 → 14.30 → 17.30
		{"0.075", "13.73"}, // Flipkart small:  7.50 →  9.75 → 10.73 → 13.73
		{"0.200", "31.6"},  // Flipkart large: 20.00 → 26.00 → 28.60 → 31.60
	} {
		got, _ := landedPrice(base(func(r *row) { r.PackQty = s(c.pack) }))
		if got == nil {
			t.Fatalf("pack %s: no price", c.pack)
		}
		if *got != c.want {
			t.Errorf("pack %s → %s, want %s", c.pack, *got, c.want)
		}
	}
}

func TestMissingInputsGiveNoPriceRatherThanZero(t *testing.T) {
	// An item never purchased has no base price. Pricing it from zero would put
	// a confident ₹3.00 on screen — the flat costs alone — for produce whose
	// cost nobody knows.
	if got, _ := landedPrice(base(func(r *row) { r.BasePrice = nil })); got != nil {
		t.Errorf("no base price should give no answer, got %s", *got)
	}
	if got, _ := landedPrice(base(func(r *row) { r.PackQty = nil })); got != nil {
		t.Errorf("no pack size should give no answer, got %s", *got)
	}
	if got, _ := landedPrice(base(func(r *row) { r.PackQty = s("0") })); got != nil {
		t.Errorf("a zero pack size should give no answer, got %s", *got)
	}
}

func TestZeroInputsAreLeftOutOfTheWorking(t *testing.T) {
	// A row with nothing filled in should read as the material cost, with no
	// steps claiming a margin that was never applied.
	got, steps := landedPrice(base(func(r *row) {
		r.GradingPct, r.VendorMargin = "0", "0"
		r.PackagingCost, r.LabourCost, r.TransitCost = "0", "0", "0"
	}))
	if got == nil || *got != "11" {
		t.Fatalf("bare price = %v, want 11", got)
	}
	if len(steps) != 1 {
		t.Errorf("want only the material step, got %+v", steps)
	}
}
