package pur

// Exploding Cut & Process baskets into component demand for the buying list.
//
// A basket ("Pooja Basket") is assembled during packing, not bought, so it must
// never appear on the buying list. What has to be bought is the produce inside
// it — mixed in with everything else the day needs. Each basket ordered adds
// (baskets x per-basket qty) to its components' demand, in each component's own
// stock unit, merged with any demand those components already carry directly.

import (
	"context"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/uom"
)

// explodeRecipes appends the component demand of the ordered baskets to demands,
// merging into an existing line for the same component-and-unit where one is
// present. recipeBaskets maps a recipe item to the total baskets ordered for it.
func explodeRecipes(
	ctx context.Context, tx pgx.Tx,
	recipeBaskets map[uuid.UUID]dec.D, demands *[]planInput, defaultBuffer dec.D,
) error {
	ids := make([]uuid.UUID, 0, len(recipeBaskets))
	for id := range recipeBaskets {
		ids = append(ids, id)
	}
	rows, err := tx.Query(ctx, `
		SELECT rc.recipe_item_id, rc.component_item_id, trim_scale(rc.qty)::text, rc.uom,
		       ci.base_uom, ci.uom_conversions,
		       trim_scale(ci.buffer_pct)::text, trim_scale(ci.wastage_pct_override)::text,
		       trim_scale(ci.wastage_pct_learned)::text, trim_scale(ci.crate_kg)::text
		FROM recipe_components rc
		JOIN items ci ON ci.tenant_id = rc.tenant_id AND ci.id = rc.component_item_id
		            AND ci.status = 'active'
		WHERE rc.tenant_id = current_tenant() AND rc.recipe_item_id = ANY($1)`, ids)
	if err != nil {
		return err
	}
	// Component demand accumulated in the component's own base unit.
	type compAcc struct {
		qty                                dec.D
		baseUOM                            string
		buffer, override, learned, crateKg *string
	}
	acc := map[uuid.UUID]*compAcc{}
	for rows.Next() {
		var recipeID, compID uuid.UUID
		var qtyStr, uomStr, compBase string
		var conv []byte
		var buffer, override, learned, crateKg *string
		if err := rows.Scan(&recipeID, &compID, &qtyStr, &uomStr, &compBase, &conv,
			&buffer, &override, &learned, &crateKg); err != nil {
			rows.Close()
			return err
		}
		perBasket, ok := uom.ToItemUnit(dec.MustNew(qtyStr), uomStr, compBase, conv, nil)
		if !ok {
			// The component's recipe unit cannot be expressed in its base unit —
			// skip rather than invent a factor and buy the wrong quantity. The
			// demand stays unmet and visible instead of silently wrong.
			continue
		}
		add := recipeBaskets[recipeID].Mul(perBasket)
		a := acc[compID]
		if a == nil {
			a = &compAcc{qty: dec.Zero, baseUOM: compBase, buffer: buffer, override: override, learned: learned, crateKg: crateKg}
			acc[compID] = a
		}
		a.qty = a.qty.Add(add)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}

	for compID, a := range acc {
		if !a.qty.IsPositive() {
			continue
		}
		// Merge into a direct buy line for the same component and unit, if any.
		merged := false
		for i := range *demands {
			if (*demands)[i].ItemID == compID && (*demands)[i].PurchaseUOM == a.baseUOM {
				(*demands)[i].POQty = (*demands)[i].POQty.Add(a.qty)
				merged = true
				break
			}
		}
		if merged {
			continue
		}
		in := planInput{ItemID: compID, PurchaseUOM: a.baseUOM, ItemBaseUOM: a.baseUOM, POQty: a.qty}
		switch {
		case a.buffer != nil:
			in.BufferPct, in.BufferSrc = parseOr(a.buffer, dec.Zero), "item"
		case defaultBuffer.IsPositive():
			in.BufferPct, in.BufferSrc = defaultBuffer, "tenant-default"
		default:
			in.BufferPct, in.BufferSrc = dec.Zero, "none"
		}
		switch {
		case a.override != nil:
			in.Wastage, in.WastageSrc = parseOr(a.override, dec.Zero), "override"
		case a.learned != nil:
			in.Wastage, in.WastageSrc = parseOr(a.learned, dec.Zero), "learned"
		default:
			in.Wastage, in.WastageSrc = dec.Zero, "none"
		}
		if a.crateKg != nil {
			ck := parseOr(a.crateKg, dec.Zero)
			in.CrateKg = &ck
		}
		*demands = append(*demands, in)
	}
	return nil
}
