package ind

// Deriving a pack weight from a marketplace UOM string.
//
// Marketplaces describe a pack in free text and are not consistent about it,
// even for the same product across two files: "500 g", "300-350 G",
// "3Units(350-380g)", "(500-600) g", "1 unit (150 - 160 g)". The importer needs
// one number — kilograms per pack — so an unknown code can be onboarded without
// a human typing a conversion for every SKU.
//
// The rule the data supports: when a weight appears anywhere in the string it
// is the weight of the WHOLE pack, not of one piece. "3Units(350-380g)" is 365 g
// for the three, which matches the conversions the catalogue was built with.
// A range collapses to its midpoint.
//
// A string with a count but no weight — "2 units" — is deliberately NOT
// derivable. Guessing a weight there would put a number in the ledger that
// nobody measured, and every downstream quantity would inherit it.

import (
	"regexp"
	"strconv"
	"strings"
)

// One weight token: a number (or a range) followed by a gram/kilogram unit.
// The unit may be separated by spaces and the range may repeat the unit, as in
// "450 g - 550 g" and "180 g - 200 g".
var weightRe = regexp.MustCompile(
	`(?i)(\d+(?:\.\d+)?)\s*(?:g|gm|gms|gram|grams|kg|kgs)?\s*(?:-|–|to)\s*(\d+(?:\.\d+)?)\s*(g|gm|gms|gram|grams|kg|kgs)|(\d+(?:\.\d+)?)\s*(g|gm|gms|gram|grams|kg|kgs)`,
)

// unitFactor converts a matched unit token to kilograms.
func unitFactor(unit string) float64 {
	switch strings.ToLower(strings.TrimSpace(unit)) {
	case "kg", "kgs":
		return 1
	default: // g, gm, gms, gram, grams
		return 0.001
	}
}

// parseUomKg reads kilograms-per-pack out of a marketplace UOM string.
//
// Returns ok=false when the string carries no weight at all ("2 units"), which
// is the caller's signal to quarantine the row rather than invent a conversion.
func parseUomKg(uom string) (float64, bool) {
	s := strings.TrimSpace(uom)
	if s == "" {
		return 0, false
	}
	// Brackets carry the weight as often as they carry the count, so they are
	// stripped rather than skipped: "(500-600) g" and "3Units(350-380g)" both
	// hide the number a naive scan would miss.
	s = strings.NewReplacer("(", " ", ")", " ", "[", " ", "]", " ").Replace(s)

	m := weightRe.FindStringSubmatch(s)
	if m == nil {
		return 0, false
	}
	// Range form: groups 1 and 2 are the bounds, group 3 the unit.
	if m[1] != "" && m[2] != "" {
		lo, err1 := strconv.ParseFloat(m[1], 64)
		hi, err2 := strconv.ParseFloat(m[2], 64)
		if err1 != nil || err2 != nil {
			return 0, false
		}
		kg := ((lo + hi) / 2) * unitFactor(m[3])
		return round3f(kg), kg > 0
	}
	// Single form: group 4 the number, group 5 the unit.
	v, err := strconv.ParseFloat(m[4], 64)
	if err != nil {
		return 0, false
	}
	kg := v * unitFactor(m[5])
	return round3f(kg), kg > 0
}

// round3f matches the 3-decimal scale quantities are stored at.
func round3f(v float64) float64 {
	return float64(int64(v*1000+0.5)) / 1000
}

// One count token: a number immediately followed by a piece/unit word.
// Longest alternatives first so "6units" yields 6 and not a partial match on
// "unit"; either way the captured number is the same.
var countRe = regexp.MustCompile(`(?i)(\d+(?:\.\d+)?)\s*(?:units|unit|pieces|piece|pcs|pc|nos)`)

// parseUomCount reads pieces-per-pack out of a marketplace UOM string, for
// items whose base unit is a count rather than a weight.
//
// It requires an explicit count word. Without that guard "100gm" would read as
// 100 pieces on a piece-based item — a hundredfold error that looks entirely
// ordinary on the purchase list. A string that carries a weight as well as a
// count ("1unit(2kg)", "2pieces(600-800g)") still yields the count, because on
// a piece item the pack is one unit or two pieces however it is annotated.
func parseUomCount(uom string) (float64, bool) {
	m := countRe.FindStringSubmatch(strings.TrimSpace(uom))
	if m == nil {
		return 0, false
	}
	v, err := strconv.ParseFloat(m[1], 64)
	if err != nil || v <= 0 {
		return 0, false
	}
	return round3f(v), true
}

// packFor derives how much of an item's base UOM one ordered unit of a pack is,
// reading the marketplace's own wording. A kilogram item needs the pack weight;
// a piece item needs the piece count. Neither is invented: a string that states
// neither returns false and the row waits for a human (FR-IND-05).
func packFor(baseUOM, uom string) (float64, bool) {
	switch NormalizeUOM(baseUOM) {
	case "kg":
		return parseUomKg(uom)
	case "piece", "pieces", "pc", "pcs", "unit", "units":
		return parseUomCount(uom)
	default:
		// A "pack"-denominated item: one ordered pack is one pack unless the
		// file says otherwise, and a count word is the only thing that could.
		if n, ok := parseUomCount(uom); ok {
			return n, true
		}
		return 0, false
	}
}
