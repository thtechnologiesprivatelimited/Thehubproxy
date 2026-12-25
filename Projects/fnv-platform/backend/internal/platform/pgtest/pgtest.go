// Package pgtest provides the shared database test harness. Tests that need
// Postgres call Pool(t); locally without TEST_DATABASE_URL they skip, in CI
// the service container makes them run.
package pgtest

import (
	"context"
	"fmt"
	neturl "net/url"
	"os"
	"sync"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
	"github.com/netsphere/fnv-platform/backend/migrations"
)

var (
	once sync.Once
	pool *pgxpool.Pool
	err  error
)

func Pool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping database test")
	}
	once.Do(func() {
		ctx := context.Background()
		var super *pgxpool.Pool
		super, err = pgxpool.New(ctx, url)
		if err != nil {
			return
		}
		defer super.Close()
		if err = resetSchema(ctx, super); err != nil {
			return
		}
		if err = migrations.Apply(ctx, super); err != nil {
			return
		}
		// Tests must run as a NON-superuser: superusers bypass row-level
		// security even with FORCE, which would silently disable the second
		// isolation layer in every test (and did, before this existed).
		if _, err = super.Exec(ctx, `
			DO $$ BEGIN
				IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'fnv_app_test') THEN
					CREATE ROLE fnv_app_test LOGIN PASSWORD 'fnv_app_test';
				END IF;
			END $$;
			GRANT USAGE ON SCHEMA public TO fnv_app_test;
			GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO fnv_app_test;
			GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO fnv_app_test;`); err != nil {
			return
		}
		var appURL string
		if appURL, err = withUser(url, "fnv_app_test", "fnv_app_test"); err != nil {
			return
		}
		pool, err = pgxpool.New(ctx, appURL)
	})
	if err != nil {
		t.Fatalf("pgtest: %v", err)
	}
	return pool
}

func withUser(dbURL, user, password string) (string, error) {
	u, err := neturl.Parse(dbURL)
	if err != nil {
		return "", err
	}
	u.User = neturl.UserPassword(user, password)
	return u.String(), nil
}

func resetSchema(ctx context.Context, pool *pgxpool.Pool) error {
	_, e := pool.Exec(ctx, `DROP SCHEMA public CASCADE; CREATE SCHEMA public`)
	return e
}

// NewTenant creates a tenant and returns a context scoped to it.
func NewTenant(t *testing.T, pool *pgxpool.Pool) (context.Context, uuid.UUID) {
	t.Helper()
	ctx := context.Background()
	id := uuid.New()
	tx, e := tenancy.BeginPlatform(ctx, pool)
	if e != nil {
		t.Fatal(e)
	}
	defer tx.Rollback(ctx)
	if _, e := tx.Exec(ctx, `INSERT INTO tenants (id, name) VALUES ($1, $2)`,
		id, fmt.Sprintf("test-tenant-%s", id.String()[:8])); e != nil {
		t.Fatal(e)
	}
	if e := tx.Commit(ctx); e != nil {
		t.Fatal(e)
	}
	return tenancy.WithScope(ctx, tenancy.Scope{TenantID: id}), id
}
