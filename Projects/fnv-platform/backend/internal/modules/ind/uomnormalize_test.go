package ind

import (
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
)

// Every spelling group actually present in the estate must fold to one key —
// these are the 12 groups measured before ADR 0007 stage 1 was written.
func TestNormalizeUOMFoldsRealSpellingGroups(t *testing.T) {
	groups := [][]string{
		{"200 g", "200g", "200 G"},
		{"250 G", "250g", "250 g"},
		{"2 Units", "2 units", "2Units"},
		{"1unit", "1 unit"},
		{"240-260g", "240-260 g"},
		{"250gm", "250 gm"},
		{"2kg", "2 kg"},
		{"3 Units", "3 units"},
		{"400-450 g", "400-450g"},
		{"500gm", "500 gm"},
		{"6 units", "6 Units"},
		{"70-80g", "70-80 g"},
	}
	for _, group := range groups {
		want := NormalizeUOM(group[0])
		for _, spelling := range group[1:] {
			if got := NormalizeUOM(spelling); got != want {
				t.Errorf("%q -> %q, want %q (same pack as %q)", spelling, got, want, group[0])
			}
		}
	}
}

// The fold must not merge packs that are genuinely different. Dots and hyphens
// carry meaning, which is why only case and whitespace are folded.
func TestNormalizeUOMKeepsDistinctPacksApart(t *testing.T) {
	distinct := [][2]string{
		{"1.0 units", "10 units"},   // the dot is the whole difference
		{"250 g", "250 kg"},         // unit
		{"2 units", "3 units"},      // count
		{"400-450g", "400-550g"},    // range
		{"1 unit", "1 unit (2 kg)"}, // annotated pack is a different key
	}
	for _, pair := range distinct {
		if NormalizeUOM(pair[0]) == NormalizeUOM(pair[1]) {
			t.Errorf("%q and %q folded together but are different packs", pair[0], pair[1])
		}
	}
}

// The point of the fold: a conversion learned under one spelling resolves a
// row that arrives under any other. Before this, "200 G" quarantined a row for
// an item whose map already held "200 g".
func TestToBaseResolvesAcrossSpellings(t *testing.T) {
	conversions := []byte(`{"200g": 0.2, "1 unit (2 kg)": 2}`)
	for _, spelling := range []string{"200g", "200 g", "200 G", "200  G"} {
		got, ok := toBase(dec.FromInt(3), spelling, "kg", conversions, nil)
		if !ok {
			t.Fatalf("%q did not resolve", spelling)
		}
		if got.String() != "0.6" {
			t.Errorf("%q -> %s, want 0.6", spelling, got.String())
		}
	}
	// A pack the map has never seen still fails, so unknown packs keep
	// quarantining rather than silently resolving to something plausible.
	if _, ok := toBase(dec.FromInt(3), "350 g", "kg", conversions, nil); ok {
		t.Error("an unmapped pack resolved; it must quarantine")
	}
	// Case-folded base UOM passthrough.
	if got, ok := toBase(dec.FromInt(4), "KG", "kg", conversions, nil); !ok || got.String() != "4" {
		t.Errorf("base-uom passthrough: %v %v", got, ok)
	}
}
