package pur

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/uom"
)

// splitByWeights divides one bought quantity across the SKUs it covers.
//
// A buyer standing at the mandi buys ten kilos of baby potato. The ledger keeps
// stock per item, so those ten kilos have to land on the 300 gm SKU and the
// 500 gm SKU in some proportion — and the honest proportion is what each still
// needs. Buy exactly what the day asked for and the split is exactly right;
// only the excess above demand is apportioned by judgement rather than known.
//
// whole is for units that cannot be halved. Largest remainder is used there:
// floor every share, then hand the leftovers one at a time to the biggest
// discarded fractions. The parts always sum to the total — nothing is invented
// to make a number look tidy and nothing evaporates in rounding.
//
// pck.allocate applies the same rule when sharing short stock across stores.
// The two are kept apart deliberately: that one is keyed on stores and carries
// per-store pack sizes, and folding them together would mean one function
// serving two different questions. If a third caller appears, they should be
// merged into platform code rather than copied a third time.
//
// Returns nil when the weights cannot decide anything — no members, or a
// non-positive total — because an arbitrary split of real produce is worse
// than refusing.
func splitByWeights(total dec.D, weights []dec.D, whole bool) []dec.D {
	if len(weights) == 0 || !total.IsPositive() {
		return nil
	}
	if len(weights) == 1 {
		return []dec.D{total}
	}

	sum := dec.Zero
	for _, w := range weights {
		if w.IsPositive() {
			sum = sum.Add(w)
		}
	}
	// Nothing left to need — everything is already bought, and this is extra.
	// Split it evenly rather than piling it all on whoever happens to be first.
	if !sum.IsPositive() {
		even := make([]dec.D, len(weights))
		for i := range even {
			even[i] = dec.FromInt(1)
		}
		return splitByWeights(total, even, whole)
	}

	out := make([]dec.D, len(weights))
	if !whole {
		handed := dec.Zero
		for i, w := range weights {
			if !w.IsPositive() {
				out[i] = dec.Zero
				continue
			}
			out[i] = dec.Money(total.Mul(w).Div(sum))
			handed = handed.Add(out[i])
		}
		// Rounding can leave the parts a hair off the whole. Put the difference
		// on the largest share, where it is proportionally smallest.
		if diff := total.Sub(handed); !diff.IsZero() {
			out[largest(out)] = out[largest(out)].Add(diff)
		}
		return out
	}

	// Whole units: floor each share, then distribute what is left over.
	type rem struct {
		i    int
		frac dec.D
	}
	handed := dec.Zero
	rems := make([]rem, 0, len(weights))
	for i, w := range weights {
		if !w.IsPositive() {
			out[i] = dec.Zero
			continue
		}
		exact := total.Mul(w).Div(sum)
		floored := exact.Floor()
		out[i] = floored
		handed = handed.Add(floored)
		rems = append(rems, rem{i, exact.Sub(floored)})
	}
	one := dec.FromInt(1)
	for total.Sub(handed).Cmp(one) >= 0 && len(rems) > 0 {
		best := 0
		for k := range rems {
			if rems[k].frac.Cmp(rems[best].frac) > 0 {
				best = k
			}
		}
		out[rems[best].i] = out[rems[best].i].Add(one)
		handed = handed.Add(one)
		rems = append(rems[:best], rems[best+1:]...)
	}
	// A fractional tail on a counted unit means the buyer typed one — keep it
	// rather than silently dropping produce that was actually paid for.
	if diff := total.Sub(handed); diff.IsPositive() {
		out[largest(out)] = out[largest(out)].Add(diff)
	}
	return out
}

func largest(xs []dec.D) int {
	best := 0
	for i := range xs {
		if xs[i].Cmp(xs[best]) > 0 {
			best = i
		}
	}
	return best
}

// expandBuyGroups turns a line bought against a product group into one line per
// SKU, splitting the quantity by what each still needs.
//
// Crates are handed to the first resulting line rather than divided: crates are
// counted objects returned to a vendor, and a third of a crate is not something
// anyone can give back. The money follows the quantity, because rate is per
// unit and every member of a group is bought in the same unit.
//
// Anything without a buyGroup passes through untouched.
func expandBuyGroups(ctx context.Context, tx pgx.Tx, lines []lineInput, date string) ([]lineInput, error) {
	if !slices.ContainsFunc(lines, func(l lineInput) bool { return l.BuyGroup != "" }) {
		return lines, nil
	}

	out := make([]lineInput, 0, len(lines))
	for _, l := range lines {
		if l.BuyGroup == "" {
			out = append(out, l)
			continue
		}
		qty, err := dec.New(l.Qty)
		if err != nil || !qty.IsPositive() {
			return nil, fmt.Errorf("qty must be a positive number on every line")
		}

		type member struct {
			id        uuid.UUID
			baseUOM   string
			remaining dec.D
		}
		rows, err := tx.Query(ctx, `
			SELECT i.id, i.base_uom,
			       trim_scale(GREATEST(
			           COALESCE(l.adjusted_qty, l.computed_qty, 0) - COALESCE(b.total, 0), 0))::text
			FROM items i
			LEFT JOIN purchase_plan_lines l
			       ON l.tenant_id = i.tenant_id AND l.item_id = i.id
			      AND l.fulfilment_date = $2::date
			      AND COALESCE(NULLIF(l.purchase_uom, ''), i.base_uom)
			          = COALESCE(NULLIF($3, ''), i.base_uom)
			LEFT JOIN (
			        SELECT pl.item_id, pl.uom, SUM(pl.qty) AS total
			        FROM purchase_lines pl
			        JOIN purchases p ON p.tenant_id = pl.tenant_id AND p.id = pl.purchase_id
			        WHERE pl.tenant_id = current_tenant()
			          AND p.fulfilment_date = $2::date AND p.status = 'active'
			        GROUP BY pl.item_id, pl.uom
			      ) b ON b.item_id = i.id
			         AND b.uom = COALESCE(NULLIF($3, ''), i.base_uom)
			WHERE i.tenant_id = current_tenant() AND i.buy_group = $1 AND i.status = 'active'
			ORDER BY i.name_en`, l.BuyGroup, date, l.UOM)
		if err != nil {
			return nil, fmt.Errorf("could not read the products in %q", l.BuyGroup)
		}
		var members []member
		for rows.Next() {
			var m member
			var rem string
			// 3 columns selected, 3 Scan targets — keep in lockstep.
			if err := rows.Scan(&m.id, &m.baseUOM, &rem); err != nil {
				rows.Close()
				return nil, fmt.Errorf("could not read the products in %q", l.BuyGroup)
			}
			m.remaining = dec.MustNew(rem)
			members = append(members, m)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, fmt.Errorf("could not read the products in %q", l.BuyGroup)
		}
		if len(members) == 0 {
			return nil, fmt.Errorf("no active products are in the group %q", l.BuyGroup)
		}

		// Members must agree on the unit, or the split would be adding kilos to
		// pieces. The admin is where that is fixed, so say so plainly.
		unit := l.UOM
		if unit == "" {
			unit = members[0].baseUOM
		}
		for _, m := range members {
			if !strings.EqualFold(m.baseUOM, members[0].baseUOM) {
				return nil, fmt.Errorf(
					"the products in %q are not all measured in %s, so a single quantity cannot be split between them",
					l.BuyGroup, members[0].baseUOM)
			}
		}

		weights := make([]dec.D, len(members))
		for i, m := range members {
			weights[i] = m.remaining
		}
		parts := splitByWeights(qty, weights, uom.IsCounted(unit))
		if parts == nil {
			return nil, fmt.Errorf("could not split %s %s across %q", l.Qty, unit, l.BuyGroup)
		}
		for i, m := range members {
			if !parts[i].IsPositive() {
				continue // a SKU that needs nothing is not bought for
			}
			part := l
			part.BuyGroup = ""
			part.ItemID = m.id
			part.Qty = parts[i].String()
			if i > 0 {
				part.CratesTaken = 0
			}
			out = append(out, part)
		}
	}
	return out, nil
}
