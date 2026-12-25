package ind

import "testing"

// Every string here was taken from the tenant's real Flipkart indent, so the
// parser is pinned to what the marketplace actually sends rather than a tidy
// invention.
func TestParseUomKgRealStrings(t *testing.T) {
	cases := []struct {
		uom  string
		want float64
	}{
		// Plain weights.
		{"500 g", 0.5},
		{"200 g", 0.2},
		{"125 g", 0.125},
		{"10 g", 0.01},
		{"80 gm", 0.08},
		{"250 gm", 0.25},

		// Ranges collapse to the midpoint.
		{"300-350 G", 0.325},
		{"400-600 g", 0.5},
		{"240-260 g", 0.25},
		{"950-1050g", 1.0},
		{"450 g - 550 g", 0.5},
		{"180 g - 200 g", 0.19},

		// Brackets hide the number a naive scan misses.
		{"(500-600) g", 0.55},

		// A count plus a bracketed pack weight: the weight is the whole pack,
		// which is how the existing catalogue conversions were built.
		{"3Units(350-380g)", 0.365},
		{"2 units(350-450g)", 0.4},
		{"1 unit (150 - 160 g)", 0.155},
		{"1.0Units(140-170g)", 0.155},
		{"2 pieces (250-350 g)", 0.3},
		{"1 Piece (200 g - 240 g)", 0.22},
		{"250g(240-260 g)", 0.25},
		{"300-400g (2 unit)", 0.35},
	}
	for _, c := range cases {
		got, ok := parseUomKg(c.uom)
		if !ok {
			t.Errorf("parseUomKg(%q) gave up; want %v", c.uom, c.want)
			continue
		}
		if diff := got - c.want; diff > 0.0005 || diff < -0.0005 {
			t.Errorf("parseUomKg(%q) = %v, want %v", c.uom, got, c.want)
		}
	}
}

// The whole safety of auto-creation rests on this: a pack described only as a
// count carries no weight anybody measured. Inventing one would put a number in
// the ledger that every downstream quantity then inherits, so the parser must
// refuse and let the row quarantine.
func TestParseUomKgRefusesCountOnly(t *testing.T) {
	for _, uom := range []string{"2 units", "3 Units", "2Units", "1unit", "1 Piece", "", "   ", "each"} {
		if kg, ok := parseUomKg(uom); ok {
			t.Errorf("parseUomKg(%q) invented %v kg; it must refuse", uom, kg)
		}
	}
}

func TestParseUomKgHandlesKilograms(t *testing.T) {
	for _, c := range []struct {
		uom  string
		want float64
	}{
		{"1 unit (2 kg)", 2},
		{"5 kg", 5},
		{"1.5kg", 1.5},
	} {
		got, ok := parseUomKg(c.uom)
		if !ok || got != c.want {
			t.Errorf("parseUomKg(%q) = %v/%v, want %v", c.uom, got, ok, c.want)
		}
	}
}

// A zero weight is not a usable conversion: multiplying by it books every
// order as nothing at all.
func TestParseUomKgRefusesZero(t *testing.T) {
	if kg, ok := parseUomKg("0 g"); ok {
		t.Errorf("parseUomKg(\"0 g\") = %v, want refusal", kg)
	}
}
