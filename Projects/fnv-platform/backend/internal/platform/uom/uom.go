// Package uom answers one question that several modules need and had each
// started answering for themselves: is this unit something you count, or
// something you weigh?
//
// It matters because a counted unit cannot hold a fraction. Half a kilo of
// tomato is a real quantity; half an avocado is not a thing anyone can pack,
// load or receive. Any code that divides a quantity — proportional allocation,
// pack splitting, shortfall sharing — has to know which kind it is holding.
//
// The list lived in four copies (ind.isCountedUnit, itm.validatePackSize,
// ind/grid.go, ind/uomweight.go), each with a comment explaining that three
// words were not worth a package. The list is now eight words and the copies
// had begun to disagree, so it lives here.
package uom

import (
	"encoding/json"
	"strings"

	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
)

// counted names units that denominate whole things. Deliberately a whitelist
// of countable units rather than a blacklist of weights: an unrecognised unit
// is treated as divisible, which is the safe failure. Wrongly calling kg
// countable would silently round real weights to whole kilos; wrongly calling
// a counted unit divisible reproduces the fractional-avocado bug, which is
// visible on screen and gets fixed.
var counted = map[string]bool{
	"piece": true, "pieces": true, "pc": true, "pcs": true,
	"unit": true, "units": true, "nos": true, "no": true,
	"pack": true, "packs": true, "packet": true, "packets": true,
	"dozen": true, "dozens": true,
	"bunch": true, "bunches": true,
	"bundle": true, "bundles": true,
	"box": true, "boxes": true,
	"crate": true, "crates": true,
	"tray": true, "trays": true,
	"bag": true, "bags": true,
	"head": true, "heads": true,
	// A punnet is the small basket berries and cherry tomatoes are sold in.
	// Added when it was offered in the admin's conversion-unit picker: an
	// unlisted unit falls through to "divisible", and the allocator would then
	// hand a store 0.6 of a punnet — the fractional-avocado bug again.
	"punnet": true, "punnets": true,
}

// IsCounted reports whether quantities in this unit must be whole numbers.
func IsCounted(u string) bool {
	return counted[strings.ToLower(strings.TrimSpace(u))]
}

// weights denominate a divisible quantity — the opposite of counted. Kept as
// its own set so a purchase unit can be validated as "a real unit" (a weight
// OR a counted thing) without the two being confused.
var weights = map[string]bool{
	"kg": true, "kgs": true, "kilogram": true, "kilograms": true,
	"g": true, "gm": true, "gms": true, "gram": true, "grams": true,
}

// IsWeightUnit reports whether the unit is a weight (a divisible quantity).
func IsWeightUnit(u string) bool {
	return weights[strings.ToLower(strings.TrimSpace(u))]
}

// IsBuyUnit reports whether an SKU may be bought in this unit: a weight, or a
// counted whole-thing unit. The empty string means "the item's own unit" and
// is the caller's concern, not a buy unit in itself — so it is not accepted
// here. This is the one gate the mapping screens validate a purchase unit
// against, replacing the hardcoded kg/piece/pack list they each carried.
func IsBuyUnit(u string) bool {
	return IsWeightUnit(u) || IsCounted(u)
}

// ToItemUnit converts a quantity counted in `from` into the item's own unit.
// Returns false when nothing on the item can express that unit, so the caller
// refuses rather than inventing a factor.
//
// Shared rather than copied. Countability (IsCounted) already had four drifting
// copies before it was pulled in here, and this conversion is the same kind of
// rule: the one place that decides what a number MEANS. po_lines.base_qty is
// denominated in the line's purchase_uom — the migration says so outright —
// so anything summing it against a base-unit figure has to come through here.
func ToItemUnit(qty dec.D, from, baseUOM string, conversions []byte, crateKg *dec.D) (dec.D, bool) {
	if from == "" || strings.EqualFold(from, baseUOM) {
		return dec.Qty(qty), true
	}
	if strings.EqualFold(from, "crate") && crateKg != nil && crateKg.IsPositive() {
		return dec.Qty(qty.Mul(*crateKg)), true
	}
	var m map[string]json.Number
	if len(conversions) > 0 && json.Unmarshal(conversions, &m) == nil {
		for k, v := range m {
			if !strings.EqualFold(k, from) {
				continue
			}
			f, err := dec.New(v.String())
			if err == nil && f.IsPositive() {
				return dec.Qty(qty.Mul(f)), true
			}
		}
	}
	return dec.Zero, false
}
