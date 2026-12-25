// Package tenancy is the single enforcement point for tenant isolation
// (FR-TEN-01, FR-NFR-09). Every request carries a Scope derived from the JWT
// tid claim; every transaction opened through Begin sets app.tenant_id so the
// Postgres RLS policies apply as a second enforcement layer beneath the
// application-level scoping.
package tenancy

import (
	"context"
	"errors"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Scope struct {
	TenantID uuid.UUID
}

type ctxKey struct{}

var ErrNoScope = errors.New("tenancy: no tenant scope on context")

func WithScope(ctx context.Context, s Scope) context.Context {
	return context.WithValue(ctx, ctxKey{}, s)
}

func FromContext(ctx context.Context) (Scope, error) {
	s, ok := ctx.Value(ctxKey{}).(Scope)
	if !ok || s.TenantID == uuid.Nil {
		return Scope{}, ErrNoScope
	}
	return s, nil
}

// Begin opens a transaction bound to the context's tenant scope. The RLS
// session variable is transaction-local (set_config with is_local = true), so
// pooled connections never leak a tenant across requests.
func Begin(ctx context.Context, pool *pgxpool.Pool) (pgx.Tx, error) {
	scope, err := FromContext(ctx)
	if err != nil {
		return nil, err
	}
	tx, err := pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, "SELECT set_config('app.tenant_id', $1, true)", scope.TenantID.String()); err != nil {
		_ = tx.Rollback(ctx)
		return nil, err
	}
	return tx, nil
}

// BeginPlatform opens a transaction WITHOUT tenant scope for platform-operator
// work (tenant creation, cross-tenant maintenance jobs). It sets the RLS
// bypass marker used by the platform_operator policies. Modules must never
// call this; it is reserved for cmd/platformctl and kernel jobs.
func BeginPlatform(ctx context.Context, pool *pgxpool.Pool) (pgx.Tx, error) {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, "SELECT set_config('app.platform_op', 'true', true)"); err != nil {
		_ = tx.Rollback(ctx)
		return nil, err
	}
	return tx, nil
}
