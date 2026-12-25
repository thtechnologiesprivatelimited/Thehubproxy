// Package jobs wraps asynq with tenant-stamped payloads and job_runs progress
// tracking so long imports can show progress within seconds of upload
// (FR-IND-02, FR-NFR-01). Job types registered so far:
//
//	ledger.verify  nightly balance reconciliation across all tenants
//
// Module jobs (import.parse, wastage.learn, label.render, ...) register with
// their milestones.
package jobs

import (
	"context"
	"encoding/json"

	"github.com/google/uuid"
	"github.com/hibiken/asynq"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

const (
	TypeLedgerVerify  = "ledger.verify"
	TypeWastageLearn  = "wastage.learn"
	TypeLicenceExpiry = "licence.expiry"
)

// Envelope wraps every payload with its tenant so handlers can rebuild the
// scope. Platform-wide jobs (ledger.verify) use uuid.Nil.
type Envelope struct {
	TenantID uuid.UUID       `json:"tenant_id"`
	Payload  json.RawMessage `json:"payload"`
}

type Client struct {
	inner *asynq.Client
}

func NewClient(redisAddr string) *Client {
	return &Client{inner: asynq.NewClient(asynq.RedisClientOpt{Addr: redisAddr})}
}

func (c *Client) Close() error { return c.inner.Close() }

// Enqueue stamps the context's tenant onto the task payload.
func (c *Client) Enqueue(ctx context.Context, jobType string, payload any, opts ...asynq.Option) error {
	env := Envelope{}
	if scope, err := tenancy.FromContext(ctx); err == nil {
		env.TenantID = scope.TenantID
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	env.Payload = raw
	body, err := json.Marshal(env)
	if err != nil {
		return err
	}
	_, err = c.inner.EnqueueContext(ctx, asynq.NewTask(jobType, body), opts...)
	return err
}

// Run tracks one job execution in job_runs for progress reporting.
type Run struct {
	ID   uuid.UUID
	pool *pgxpool.Pool
}

func StartRun(ctx context.Context, pool *pgxpool.Pool, jobType string) (*Run, error) {
	scope, err := tenancy.FromContext(ctx)
	if err != nil {
		return nil, err
	}
	r := &Run{ID: uuid.New(), pool: pool}
	tx, err := tenancy.Begin(ctx, pool)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `
		INSERT INTO job_runs (tenant_id, id, job_type, state)
		VALUES ($1, $2, $3, 'running')`,
		scope.TenantID, r.ID, jobType); err != nil {
		return nil, err
	}
	return r, tx.Commit(ctx)
}

func (r *Run) Progress(ctx context.Context, pct int, summary any) error {
	return r.update(ctx, "running", pct, summary, nil)
}

func (r *Run) Succeed(ctx context.Context, summary any) error {
	return r.update(ctx, "succeeded", 100, summary, nil)
}

func (r *Run) Fail(ctx context.Context, jobErr error) error {
	msg := jobErr.Error()
	return r.update(ctx, "failed", 0, nil, &msg)
}

func (r *Run) update(ctx context.Context, state string, pct int, summary any, errMsg *string) error {
	scope, err := tenancy.FromContext(ctx)
	if err != nil {
		return err
	}
	summaryJSON := []byte(`{}`)
	if summary != nil {
		if summaryJSON, err = json.Marshal(summary); err != nil {
			return err
		}
	}
	tx, err := tenancy.Begin(ctx, r.pool)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `
		UPDATE job_runs
		SET state = $3, progress_pct = $4, summary = $5, error = $6, updated_at = now()
		WHERE tenant_id = $1 AND id = $2`,
		scope.TenantID, r.ID, state, pct, summaryJSON, errMsg); err != nil {
		return err
	}
	return tx.Commit(ctx)
}
