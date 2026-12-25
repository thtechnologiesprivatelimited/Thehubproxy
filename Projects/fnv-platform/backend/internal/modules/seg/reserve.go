package seg

// ADR 0005 — segregation confirmation reserves against packed stock.
//
// Packed stock is a single per-item ledger account (<itemId>/P). Confirming a
// segregation line lays claim to some of it for a store, but nothing debits the
// account until dispatch send-off. So the sum of confirmed-and-undispatched
// segregation quantities for an item could exceed what is actually packed, and
// the gap only surfaced at the gate. This enforces the invariant at confirm
// time, mirroring the FR-PCK-03 graded-stock guard one stage later:
//
//	for each item, Σ(confirmed_qty of confirmed, undispatched seg lines) ≤ P.

import (
	"context"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
)

// unreserved is the packed stock still free to claim. Pure so the arithmetic —
// the part that is easy to get subtly wrong — is tested without a database.
//
// ownPrior is this line's existing reservation (its confirmed_qty if it is
// already confirmed, else zero): re-confirming or lowering a line must not be
// blocked by the stock its own earlier confirmation already reserved.
func unreserved(pBalance, reservedByOthers, ownPrior dec.D) dec.D {
	return pBalance.Sub(reservedByOthers).Add(ownPrior)
}

// reservedPacked sums confirmed_qty over an item's confirmed segregation lines
// that have not yet been dispatched, optionally excluding one line (the one
// being re-confirmed, whose prior reservation the caller credits separately).
//
// Must run while the item's <itemId>/P account row is held (ledger.LockBalance),
// so the read is consistent with the balance the check is made against.
func reservedPacked(ctx context.Context, tx pgx.Tx, itemID, excludeLine uuid.UUID) (dec.D, error) {
	var total dec.D
	err := tx.QueryRow(ctx, `
		SELECT COALESCE(SUM(sl.confirmed_qty), 0)
		FROM segregation_lines sl
		WHERE sl.tenant_id = current_tenant()
		  AND sl.item_id = $1
		  AND sl.status = 'confirmed'
		  AND sl.id <> $2
		  AND NOT EXISTS (
		      SELECT 1 FROM dispatch_lines dl
		      JOIN dispatches d2 ON d2.tenant_id = dl.tenant_id AND d2.id = dl.dispatch_id
		      WHERE dl.tenant_id = sl.tenant_id AND dl.segregation_line_id = sl.id
		        AND d2.status <> 'corrected')`,
		itemID, excludeLine).Scan(&total)
	return total, err
}
