package itm

import (
	"context"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Catch weight says an item's packs vary in weight — avocados, watermelons,
// anything sold by the piece but weighed at the bench. The packer's screen then
// warns when a pack's weight strays from the expected figure by more than the
// item's tolerance.
//
// The tolerance is what makes that warning worth reading, and it was optional.
// A NULL read back as zero, and the check is
//
//	|actual − nominal| > nominal × (tolerance / 100)
//
// so a zero tolerance warns unless a fresh avocado weighs its nominal figure to
// the gram — which is to say, on every pack. A warning that fires every time is
// one the floor learns to dismiss within a day, and it takes the real warnings
// with it. That is worse than no check at all, because it looks like a check.
//
// So the tolerance is required whenever catch weight is on. This is enforced on
// the item's FINAL state rather than on the incoming fields, because catch
// weight and the tolerance can be set by different requests — turning the flag
// on today and clearing the tolerance next week must be refused just the same.
func checkCatchWeightTolerance(ctx context.Context, tx pgx.Tx, itemID uuid.UUID) (string, error) {
	var catch bool
	var tolerance *float64
	if err := tx.QueryRow(ctx, `
		SELECT catch_weight, weight_variance_pct
		FROM items WHERE tenant_id = current_tenant() AND id = $1`,
		itemID).Scan(&catch, &tolerance); err != nil {
		return "", err
	}
	if !catch {
		return "", nil
	}
	if tolerance == nil || *tolerance <= 0 {
		return "catch weight needs a weight tolerance above 0% — without one the " +
			"packing screen would flag every single pack, and a warning that always " +
			"fires gets ignored. Set the percentage a pack may stray from its " +
			"expected weight (around 15% for produce like avocados).", nil
	}
	return "", nil
}
