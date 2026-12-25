package pck

import (
	"math"
	"regexp"
	"strconv"
)

// countUomRe matches the count embedded in a marketplace pack UOM: the digit
// immediately before a units/pcs token. Handles "2 units", "2unit", "3Units(350-380g)",
// "1.0Units(140-170g)", "300-400g (2 unit)".
var countUomRe = regexp.MustCompile(`(?i)(\d+(?:\.\d+)?)\s*(?:units?|pcs?|pieces?|nos?)`)

// packInfo inspects an item's UOM conversions for a count-based pack — a
// marketplace SKU sold as discrete pieces (Apple Royal Gala "2 units", Banana
// "3Units(350-380g)"). Those items must be packed by the piece, not by weight,
// so the store receives exactly the count it sells. Returns the pack's weight
// (kgPerPack) and how many pieces make a pack (unitsPerPack); ok=false for
// weight-only items ("500 gm", "280-320 g"), which stay kg-based.
//
// kgPerPack can be 0 when a count UOM has no weight recorded yet — the caller
// surfaces that (mode "pack" but no factor) so a packer is never handed an
// unconvertible count.
func packInfo(conversions map[string]float64) (kgPerPack float64, unitsPerPack int, label string, ok bool) {
	// Deterministic: pick the count-based conversion with the most pieces when an
	// item carries several (map order is otherwise random). label is the
	// marketplace pack spec verbatim ("3Units(350-380g)") — it carries both the
	// pieces-per-pack and the weight range the packer needs at the bench.
	best := -1
	for lbl, kg := range conversions {
		m := countUomRe.FindStringSubmatch(lbl)
		if m == nil {
			continue // weight-only UOM
		}
		n, err := strconv.ParseFloat(m[1], 64)
		if err != nil || n <= 0 {
			continue
		}
		units := int(math.Round(n))
		if units > best {
			best = units
			kgPerPack, unitsPerPack, label, ok = kg, units, lbl, true
		}
	}
	return kgPerPack, unitsPerPack, label, ok
}
