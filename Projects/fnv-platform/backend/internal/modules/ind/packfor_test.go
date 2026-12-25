package ind

import "testing"

// The count parser must refuse anything that does not name a count. Without
// that guard "100gm" reads as 100 pieces on a piece item — a hundredfold error
// that looks entirely ordinary on the purchase list.
func TestParseUomCountRequiresACountWord(t *testing.T) {
	counts := map[string]float64{
		"3unit":             3,
		"6 units":           6,
		"1unit":             1,
		"2pieces":           2,
		"5 pcs":             5,
		"1unit(2kg)":        1, // annotated with a weight, still one unit
		"2pieces(600-800g)": 2,
		"3units(350-380g)":  3,
	}
	for uom, want := range counts {
		got, ok := parseUomCount(uom)
		if !ok || got != want {
			t.Errorf("parseUomCount(%q) = %v %v, want %v true", uom, got, ok, want)
		}
	}
	for _, uom := range []string{"100gm", "250 g", "kg", "2 kg", "", "400-450g"} {
		if got, ok := parseUomCount(uom); ok {
			t.Errorf("parseUomCount(%q) = %v true — a weight is not a count", uom, got)
		}
	}
}

// packFor reads the pack in whatever unit the ITEM is denominated in, so the
// same marketplace string means different things on a kg item and a piece item.
func TestPackForFollowsTheItemsBaseUnit(t *testing.T) {
	cases := []struct {
		baseUOM, uom string
		want         float64
		ok           bool
	}{
		// A kg item wants the weight...
		{"kg", "100gm", 0.1, true},
		{"kg", "3units(350-380g)", 0.365, true},
		{"kg", "2 units", 0, false}, // no weight anywhere: quarantine, never guess
		// ...a piece item wants the count, and takes it even from a string that
		// also states a weight — one unit is one unit however it is annotated.
		{"piece", "3unit", 3, true},
		{"piece", "1unit(2kg)", 1, true},
		{"piece", "2pieces(600-800g)", 2, true},
		{"piece", "100gm", 0, false}, // a bare weight says nothing about pieces
		// Case and spacing must not change the answer.
		{"KG", "100 GM", 0.1, true},
		{"Piece", "6 Units", 6, true},
	}
	for _, c := range cases {
		got, ok := packFor(c.baseUOM, c.uom)
		if ok != c.ok || (c.ok && got != c.want) {
			t.Errorf("packFor(%q, %q) = %v %v, want %v %v", c.baseUOM, c.uom, got, ok, c.want, c.ok)
		}
	}
}
