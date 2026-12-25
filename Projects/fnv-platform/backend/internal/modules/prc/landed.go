package prc

import (
	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
)

// landedPrice works out what one pack of this SKU costs to put on a van, and
// returns the arithmetic alongside the answer.
//
// The order matters and is not arbitrary:
//
//	material   = base price × pack size      what the produce in one pack cost
//	+ grading  = × (1 + grading%) or + ₹     a MARKUP, always added — never a
//	                                         yield loss. 30% on ₹11 is ₹14.30,
//	                                         not ₹15.71. Rupee mode adds flat.
//	+ margin   = × (1 + margin%) or + ₹      the vendor's cut, on the graded cost
//	+ costs    = packaging + labour + transit  per pack, flat
//
// Returns nil when any fetched input is missing. A landed price built on an
// absent purchase rate would be a confident number derived from nothing, and
// the screen shows a blank instead — "cannot be worked out", never "zero".
func landedPrice(x row) (*string, []step) {
	if x.BasePrice == nil || x.PackQty == nil {
		return nil, nil
	}
	base, err1 := dec.New(*x.BasePrice)
	pack, err2 := dec.New(*x.PackQty)
	if err1 != nil || err2 != nil || !pack.IsPositive() {
		return nil, nil
	}

	steps := make([]step, 0, 4)

	material := dec.Money(base.Mul(pack))
	steps = append(steps, step{Label: "material", Value: material.String()})

	// Grading is added, never subtracted: it is a margin on top of the material
	// cost, so 30% on ₹11 is ₹14.30. There is no division and therefore no
	// yield to go to zero — 100% is a legitimate doubling.
	afterGrading := material
	if g, err := dec.New(x.GradingPct); err == nil && g.IsPositive() {
		if x.GradingMode == "inr" {
			afterGrading = dec.Money(material.Add(g))
		} else {
			afterGrading = dec.Money(material.Mul(dec.FromInt(100).Add(g)).Div(dec.FromInt(100)))
		}
		steps = append(steps, step{Label: "after grading", Value: afterGrading.String()})
	}

	afterMargin := afterGrading
	if m, err := dec.New(x.VendorMargin); err == nil && m.IsPositive() {
		if x.VendorMarginMode == "inr" {
			// Flat rupees per pack: "10" means ₹10, not 10%.
			afterMargin = dec.Money(afterGrading.Add(m))
		} else {
			afterMargin = dec.Money(afterGrading.Mul(dec.FromInt(100).Add(m)).Div(dec.FromInt(100)))
		}
		steps = append(steps, step{Label: "after vendor margin", Value: afterMargin.String()})
	}

	flat := dec.Zero
	for _, v := range []string{x.PackagingCost, x.LabourCost, x.TransitCost} {
		if n, err := dec.New(v); err == nil {
			flat = flat.Add(n)
		}
	}
	final := dec.Money(afterMargin.Add(flat))
	if !flat.IsZero() {
		steps = append(steps, step{Label: "packaging + labour + transit", Value: dec.Money(flat).String()})
	}

	s := final.String()
	return &s, steps
}
