package inv

import (
	"context"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
)

// A marketplace quotes one rate per ORDER PACK. Blinkit's file says "Dasheri
// Mango · 2 pieces (300 g - 400 g) · Rate 46": ₹46 buys a pack holding two
// mangoes. The warehouse, meanwhile, dispatches in the item's base unit — 12
// pieces, 14 kg — because that is what a person weighs and counts.
//
// Those two numbers are not interchangeable, and the invoice used to multiply
// them together. The error is exactly pack_qty and it runs BOTH ways: a 250 g
// pack billed against kilos charges a quarter of what it should; a 2-piece pack
// billed against pieces charges double.
//
// billingBasis is the conversion, resolved once per PO from the PO itself.
type basis struct {
	rate    dec.D
	packQty dec.D
	uom     string
}

// toBilled converts a base-unit quantity into the unit the rate is quoted in.
func (b basis) toBilled(baseQty dec.D) dec.D {
	if b.packQty.IsZero() {
		return baseQty
	}
	return dec.Qty(baseQty.Div(b.packQty))
}

type basisSet struct {
	byItem map[uuid.UUID]basis
	// Why an item cannot be billed, kept so the refusal can name the reason
	// rather than 500ing or quietly pricing it at zero.
	problem map[uuid.UUID]string
	name    map[uuid.UUID]string
}

func (s basisSet) for_(item uuid.UUID) (basis, error) {
	if why, bad := s.problem[item]; bad {
		return basis{}, fmt.Errorf("cannot bill %s: %s", s.name[item], why)
	}
	b, ok := s.byItem[item]
	if !ok {
		return basis{}, fmt.Errorf("cannot bill %s: it was dispatched but is not on this PO, so there is no agreed rate", s.name[item])
	}
	return b, nil
}

// billingBasis reads the rate and pack size each item was ORDERED at.
//
// Anything ambiguous becomes a refusal, not a guess. The previous code took
// MAX(rate) across an item's PO lines, which silently picked the dearer of two
// conflicting rates, and COALESCE(...,0), which turned an item the marketplace
// never priced into a free one.
func billingBasis(ctx context.Context, tx pgx.Tx, poID uuid.UUID) (basisSet, error) {
	set := basisSet{
		byItem:  map[uuid.UUID]basis{},
		problem: map[uuid.UUID]string{},
		name:    map[uuid.UUID]string{},
	}
	rows, err := tx.Query(ctx, `
		SELECT pl.item_id, it.name_en,
		       count(*) FILTER (WHERE pl.rate IS NULL)      AS missing_rate,
		       count(DISTINCT pl.rate)                      AS rate_variants,
		       count(DISTINCT COALESCE(l.pack_qty, 1))      AS pack_variants,
		       trim_scale(MIN(pl.rate))::text               AS rate,
		       trim_scale(MIN(COALESCE(l.pack_qty, 1)))::text AS pack_qty,
		       MIN(COALESCE(NULLIF(pl.purchase_uom, ''), it.base_uom)) AS purchase_uom,
		       MIN(it.base_uom)                             AS base_uom
		FROM po_lines pl
		JOIN items it ON it.tenant_id = pl.tenant_id AND it.id = pl.item_id
		LEFT JOIN item_channel_links l
		       ON l.tenant_id = pl.tenant_id AND l.item_id = pl.item_id
		      AND l.channel_code = pl.channel_code
		WHERE pl.tenant_id = current_tenant() AND pl.po_id = $1
		GROUP BY pl.item_id, it.name_en`, poID)
	if err != nil {
		return set, err
	}
	defer rows.Close()

	for rows.Next() {
		var item uuid.UUID
		var name, purchaseUOM, baseUOM string
		var missingRate, rateVariants, packVariants int
		var rateStr, packStr *string
		if err := rows.Scan(&item, &name, &missingRate, &rateVariants, &packVariants,
			&rateStr, &packStr, &purchaseUOM, &baseUOM); err != nil {
			return set, err
		}
		set.name[item] = name

		switch {
		case missingRate > 0 || rateStr == nil:
			set.problem[item] = "the marketplace PO carries no rate for it"
		case rateVariants > 1:
			set.problem[item] = "the PO quotes more than one rate for it; correct the order before invoicing"
		case packVariants > 1:
			set.problem[item] = "it is ordered in more than one pack size on this PO; the billed unit is ambiguous"
		}
		if _, bad := set.problem[item]; bad {
			continue
		}

		pack := dec.MustNew(*packStr)
		if pack.IsZero() || pack.IsNegative() {
			set.problem[item] = "its pack size is not a positive number"
			continue
		}
		set.byItem[item] = basis{
			rate:    dec.MustNew(*rateStr),
			packQty: pack,
			uom:     billedUnit(pack, purchaseUOM, baseUOM),
		}
	}
	return set, rows.Err()
}

// billedUnit names what one billed unit IS. When a pack holds exactly one base
// unit the two coincide and the base unit is the honest label; otherwise the
// line bills packs, and saying "kg" would recreate the very confusion this
// whole change exists to remove.
func billedUnit(pack dec.D, purchaseUOM, baseUOM string) string {
	if pack.Equal(dec.FromInt(1)) {
		if purchaseUOM != "" {
			return purchaseUOM
		}
		return baseUOM
	}
	return "pack"
}
