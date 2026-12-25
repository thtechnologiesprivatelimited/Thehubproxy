package modules

import (
	"context"

	"github.com/jackc/pgx/v5"
)

// DayClosed reports whether a fulfilment day is closed (FR-RTV-12): dispatch
// and receiving records lock at close; the RTV window stays open. Reopening
// clears the lock.
func DayClosed(ctx context.Context, tx pgx.Tx, date string) (bool, error) {
	var closed bool
	err := tx.QueryRow(ctx, `
		SELECT EXISTS (SELECT 1 FROM day_closes
		WHERE tenant_id = current_tenant() AND fulfilment_date = $1::date AND reopened_at IS NULL)`,
		date).Scan(&closed)
	return closed, err
}
