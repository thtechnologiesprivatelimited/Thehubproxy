// The asynq worker process. Runs beside the API in the Compose stack and
// executes background jobs (SRS 11.3). M0 ships the nightly ledger.verify
// reconciliation; module jobs register here as their milestones land.
package main

import (
	"context"
	"encoding/json"
	"log"
	"os"

	"github.com/google/uuid"
	"github.com/hibiken/asynq"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/netsphere/fnv-platform/backend/internal/modules/dsp"
	"github.com/netsphere/fnv-platform/backend/internal/modules/grd"
	"github.com/netsphere/fnv-platform/backend/internal/platform/jobs"
	"github.com/netsphere/fnv-platform/backend/internal/platform/ledger"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

func main() {
	redisAddr := envOr("REDIS_ADDR", "localhost:6379")
	dbURL := os.Getenv("DATABASE_URL")
	if dbURL == "" {
		log.Fatal("DATABASE_URL is required")
	}

	pool, err := pgxpool.New(context.Background(), dbURL)
	if err != nil {
		log.Fatalf("db: %v", err)
	}
	defer pool.Close()

	srv := asynq.NewServer(
		asynq.RedisClientOpt{Addr: redisAddr},
		asynq.Config{Concurrency: 8},
	)
	mux := asynq.NewServeMux()
	mux.HandleFunc(jobs.TypeLedgerVerify, func(ctx context.Context, t *asynq.Task) error {
		return verifyAllTenants(ctx, pool)
	})
	mux.HandleFunc(jobs.TypeWastageLearn, func(ctx context.Context, t *asynq.Task) error {
		return forEachTenant(ctx, pool, func(tctx context.Context) error {
			updated, err := grd.Learn(tctx, pool)
			if err == nil {
				log.Printf("wastage.learn updated %d items", updated)
			}
			return err
		})
	})
	mux.HandleFunc(jobs.TypeLicenceExpiry, func(ctx context.Context, t *asynq.Task) error {
		return forEachTenant(ctx, pool, func(tctx context.Context) error {
			run, err := jobs.StartRun(tctx, pool, jobs.TypeLicenceExpiry)
			if err != nil {
				return err
			}
			expiring, err := dsp.ScanExpiringLicences(tctx, pool)
			if err != nil {
				_ = run.Fail(tctx, err)
				return err
			}
			// A drifting licence is caught here before the trip, not at the
			// gate; the durable job_runs summary is what the admin surfaces
			// and what a future push/SMS channel (T4) will consume.
			for _, e := range expiring {
				log.Printf("ALERT licence expiring: driver=%s licence=%s expires=%s (%d days left)",
					e.Name, e.LicenseNumber, e.LicenseExpiry, e.DaysLeft)
			}
			return run.Succeed(tctx, map[string]any{"expiringCount": len(expiring), "drivers": expiring})
		})
	})

	scheduler := asynq.NewScheduler(asynq.RedisClientOpt{Addr: redisAddr}, nil)
	// 21:30 UTC = 03:00 IST, before the mandi run begins.
	if _, err := scheduler.Register("30 21 * * *", asynq.NewTask(jobs.TypeLedgerVerify, nil)); err != nil {
		log.Fatalf("scheduler: %v", err)
	}
	// 20:30 UTC = 02:00 IST: learned wastage refreshes before purchase
	// planning (FR-GRD-06 nightly recompute).
	if _, err := scheduler.Register("30 20 * * *", asynq.NewTask(jobs.TypeWastageLearn, nil)); err != nil {
		log.Fatalf("scheduler: %v", err)
	}
	// 02:00 UTC = 07:30 IST: flag driver licences expiring within 30 days at
	// the start of the day, before trips are assigned (FR-DSP-10).
	if _, err := scheduler.Register("0 2 * * *", asynq.NewTask(jobs.TypeLicenceExpiry, nil)); err != nil {
		log.Fatalf("scheduler: %v", err)
	}
	go func() {
		if err := scheduler.Run(); err != nil {
			log.Fatalf("scheduler: %v", err)
		}
	}()

	log.Printf("worker listening on redis %s", redisAddr)
	if err := srv.Run(mux); err != nil {
		log.Fatalf("worker: %v", err)
	}
}

// forEachTenant runs fn with a tenant-scoped context for every active tenant.
func forEachTenant(ctx context.Context, pool *pgxpool.Pool, fn func(context.Context) error) error {
	ptx, err := tenancy.BeginPlatform(ctx, pool)
	if err != nil {
		return err
	}
	rows, err := ptx.Query(ctx, `SELECT id FROM tenants WHERE status = 'active'`)
	if err != nil {
		_ = ptx.Rollback(ctx)
		return err
	}
	var tenantIDs []uuid.UUID
	for rows.Next() {
		var id uuid.UUID
		if err := rows.Scan(&id); err != nil {
			_ = ptx.Rollback(ctx)
			return err
		}
		tenantIDs = append(tenantIDs, id)
	}
	rows.Close()
	_ = ptx.Rollback(ctx)

	for _, tid := range tenantIDs {
		if err := fn(tenancy.WithScope(ctx, tenancy.Scope{TenantID: tid})); err != nil {
			return err
		}
	}
	return nil
}

// verifyAllTenants recomputes every ledger balance from entries per tenant
// and logs drift loudly; a drifting ledger is an S1-class defect.
func verifyAllTenants(ctx context.Context, pool *pgxpool.Pool) error {
	ptx, err := tenancy.BeginPlatform(ctx, pool)
	if err != nil {
		return err
	}
	rows, err := ptx.Query(ctx, `SELECT id FROM tenants WHERE status = 'active'`)
	if err != nil {
		_ = ptx.Rollback(ctx)
		return err
	}
	var tenantIDs []uuid.UUID
	for rows.Next() {
		var id uuid.UUID
		if err := rows.Scan(&id); err != nil {
			_ = ptx.Rollback(ctx)
			return err
		}
		tenantIDs = append(tenantIDs, id)
	}
	rows.Close()
	_ = ptx.Rollback(ctx)

	for _, tid := range tenantIDs {
		tctx := tenancy.WithScope(ctx, tenancy.Scope{TenantID: tid})
		tx, err := tenancy.Begin(tctx, pool)
		if err != nil {
			return err
		}
		drifts, err := ledger.Verify(tctx, tx)
		_ = tx.Rollback(ctx)
		if err != nil {
			return err
		}
		if len(drifts) > 0 {
			detail, _ := json.Marshal(drifts)
			log.Printf("ALERT ledger drift tenant=%s: %s", tid, detail)
		}
	}
	log.Printf("ledger.verify completed for %d tenants", len(tenantIDs))
	return nil
}

func envOr(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}
