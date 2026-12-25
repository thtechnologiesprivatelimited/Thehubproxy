// Package numseries allocates strictly sequential, gap-free document numbers
// (FR-INV-02). Allocation happens ONLY inside the transaction that commits
// the document to its final state (e.g. invoice issue) — a rolled-back
// transaction rolls the number back too, so drafts and discarded attempts
// never consume one.
package numseries

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"

	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

// Allocate returns the next number in the series and its formatted form
// "{prefix}{number:06d}" (e.g. "FY25-26/INV-000042" with prefix
// "FY25-26/INV-"). The series row is created on first use.
func Allocate(ctx context.Context, tx pgx.Tx, seriesKey, prefix string) (int64, string, error) {
	scope, err := tenancy.FromContext(ctx)
	if err != nil {
		return 0, "", err
	}

	if _, err := tx.Exec(ctx, `
		INSERT INTO number_series (tenant_id, series_key, prefix)
		VALUES ($1, $2, $3)
		ON CONFLICT (tenant_id, series_key) DO NOTHING`,
		scope.TenantID, seriesKey, prefix); err != nil {
		return 0, "", err
	}

	var n int64
	var storedPrefix string
	if err := tx.QueryRow(ctx, `
		UPDATE number_series
		SET next_number = next_number + 1
		WHERE tenant_id = $1 AND series_key = $2
		RETURNING next_number - 1, prefix`,
		scope.TenantID, seriesKey).Scan(&n, &storedPrefix); err != nil {
		return 0, "", err
	}
	return n, fmt.Sprintf("%s%06d", storedPrefix, n), nil
}
