package itm

// Correcting an item's base unit.
//
// The base unit anchors every quantity stored against an item: the ledger, the
// order lines, the plan, the invoices. Flipping a used item from kg to piece
// would reinterpret all of that history without a single number changing, which
// is why patchItem refuses it outright and always has.
//
// But that reasoning only holds ONCE THERE IS HISTORY. An item created five
// minutes ago, against which nothing has been ordered, bought, graded or
// shipped, has nothing to reinterpret — and until now it was still stuck,
// because the Quarantine screen creates every item at the column default of
// 'kg' without asking. A distributor who buys dragon fruit by the piece got a
// kilogram item and no way back except making a second item and merging.
//
// So the rule is not "never" but "not once it means something". The guard below
// is deliberately generous about what counts as history: any row in any
// quantity-bearing table, or any stock ledger entry at all.

import (
	"context"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// quantityTables all store numbers denominated in the item's base unit, so a
// single row in any of them makes the base unit load-bearing.
//
// Deliberately NOT here: item_aliases and item_vendors (names and assignments,
// no quantities) and item_channel_links — mapping a code is exactly the work
// somebody does BEFORE the first order lands, and refusing on it would block
// the correction at the only moment it is easy. A link's pack_qty is stated in
// the purchase unit and is re-editable; the moment an order line exists,
// po_lines catches it.
//
// The list is a fixed literal, never built from input.
var quantityTables = []string{
	// po_lines is handled separately below: a superseded import still has rows
	// here, and they must not lock the unit.
	"purchase_plan_lines",
	"purchase_lines",
	"stock_ins",
	"goods_in_tickets",
	"grading_records",
	"regrade_records",
	"work_order_lines",
	"segregation_lines",
	"dispatch_lines",
	"invoice_lines",
	"wastage_records",
	"stock_adjustments",
}

// baseUnitLockedBy names the first thing that makes an item's base unit
// load-bearing, or "" when the item is still free to be corrected. The name is
// returned rather than a bool so the refusal can say WHAT is in the way —
// "already has purchases" sends somebody to look, "cannot change" does not.
func baseUnitLockedBy(ctx context.Context, tx pgx.Tx, itemID uuid.UUID) (string, error) {
	// Order lines, but only the ones still standing.
	//
	// Re-importing a corrected file voids the previous PO and marks its indent
	// replaced; the rows stay for the audit trail and are excluded from plan
	// generation, requirements and every other live figure. Counting them here
	// meant an item was locked by an import that no longer counts — so the very
	// first re-import froze the unit forever, which is precisely when a wrong
	// unit tends to be noticed. The live definition is the one every other
	// query already uses: an active PO on an active indent.
	var ordered bool
	if err := tx.QueryRow(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM po_lines l
			JOIN pos p    ON p.tenant_id = l.tenant_id AND p.id = l.po_id
			JOIN indents n ON n.tenant_id = p.tenant_id AND n.id = p.indent_id
			WHERE l.tenant_id = current_tenant() AND l.item_id = $1
			  AND p.status = 'active' AND n.status = 'active')`, itemID).Scan(&ordered); err != nil {
		return "", err
	}
	if ordered {
		return "po_lines", nil
	}

	for _, table := range quantityTables {
		var exists bool
		// #nosec G201 -- table comes from the fixed literal list above.
		q := fmt.Sprintf(`SELECT EXISTS (SELECT 1 FROM %s
			WHERE tenant_id = current_tenant() AND item_id = $1)`, table)
		if err := tx.QueryRow(ctx, q, itemID).Scan(&exists); err != nil {
			return "", err
		}
		if exists {
			return table, nil
		}
	}
	// Stock accounts are keyed "<itemId>/<grade>", so the item id is inside the
	// key rather than a column of its own. An entry means stock has moved,
	// which is the strongest form of history there is.
	var stocked bool
	if err := tx.QueryRow(ctx, `
		SELECT EXISTS (SELECT 1 FROM ledger_entries
			WHERE tenant_id = current_tenant() AND kind = 'stock_item'
			  AND key LIKE $1 || '/%')`, itemID.String()).Scan(&stocked); err != nil {
		return "", err
	}
	if stocked {
		return "stock ledger", nil
	}
	return "", nil
}

// humanTable turns a table name into something an admin recognises.
var humanTable = map[string]string{
	"po_lines":            "channel orders",
	"purchase_plan_lines": "a purchase plan",
	"purchase_lines":      "purchases",
	"stock_ins":           "goods received",
	"goods_in_tickets":    "gate tickets",
	"grading_records":     "grading",
	"regrade_records":     "re-grading",
	"work_order_lines":    "packing work orders",
	"segregation_lines":   "segregation",
	"dispatch_lines":      "dispatches",
	"invoice_lines":       "invoices",
	"wastage_records":     "wastage",
	"stock_adjustments":   "stock adjustments",
	"stock ledger":        "stock movements",
}

func lockedReason(table string) string {
	what, ok := humanTable[table]
	if !ok {
		what = table
	}
	return "the base unit cannot be changed once the item has " + what +
		" — create the item you want and merge this one into it"
}
