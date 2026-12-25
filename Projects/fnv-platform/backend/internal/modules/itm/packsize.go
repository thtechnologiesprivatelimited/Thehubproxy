package itm

// Validating "how much of the buying unit one ordered pack is".
//
// This one field did more damage than any other in the system, because it is
// silently plausible whatever you type. Measured on the client's own data:
//
//   * 155 g was typed against an avocado counted in PIECES. Every order was
//     then multiplied by 0.155, so 57 avocados became 8.835 — and packing and
//     stock reported fractions of a fruit.
//   * The gram figure from each marketplace listing was typed against items
//     counted in KILOGRAMS: tomato "500 g" stored as 500, so 116 ordered packs
//     asked the buyer for 58,000 kg of tomatoes. Blueberry, cauliflower, bitter
//     gourd and ginger were all the same shape.
//
// Nothing rejected any of it. The rule below is the part that is always true
// regardless of trade: you cannot order a FRACTION of a countable thing. A
// weight may be fractional; two thirds of an avocado may not.
//
// Deliberately NOT a plausibility ceiling on weights. 75 kg in one pack is
// absurd for produce and 48 kg is a real sack of sweet potato — no threshold
// separates them honestly, so guessing here would block real work to catch a
// mistake the unit selector on the form should prevent at the source.

import (
	"fmt"

	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
)

// countedUnits are units of things you can count. A pack of them is a whole
// number or it is a mistake.
var countedUnits = map[string]bool{
	"piece":  true,
	"pieces": true,
	"unit":   true,
	"units":  true,
	"dozen":  true,
	"bunch":  true,
	"pack":   true,
	"packs":  true,
}

// validatePackSize checks a pack size against the unit it is counted in.
// unit is the purchase unit when one is set, otherwise the item's base unit.
// Returns "" when the value is acceptable.
func validatePackSize(packQty *dec.D, unit string) string {
	if packQty == nil {
		return ""
	}
	if !packQty.IsPositive() {
		return "one pack has to be more than zero " + unit
	}
	if !countedUnits[normaliseUnit(unit)] {
		return "" // a weight or a volume: fractions are ordinary.
	}
	if !packQty.IsInteger() {
		return fmt.Sprintf(
			"one pack cannot be %s %s — a count has to be whole. "+
				"If you meant a weight, put it in the item's nominal pack weight instead",
			packQty.String(), unit)
	}
	return ""
}

// normaliseUnit lowercases and trims so "Piece" and "piece " agree.
func normaliseUnit(u string) string {
	out := make([]rune, 0, len(u))
	for _, r := range u {
		if r == ' ' || r == '\t' {
			continue
		}
		if r >= 'A' && r <= 'Z' {
			r += 'a' - 'A'
		}
		out = append(out, r)
	}
	return string(out)
}
