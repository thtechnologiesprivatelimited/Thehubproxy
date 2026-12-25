//go:build integration

// Integration tests for the store-billing money path.
//
// These MUST run against a real Postgres. sqlc parses SQL statically (there is
// no `database:` block in sqlc.yaml), so it cannot validate ON CONFLICT target
// inference -- a statement whose conflict target does not match a real index
// compiles, vets, and unit-tests clean, then fails with SQLSTATE 42P10 on the
// first live purchase. The buyer is charged and granted nothing. Only executing
// the real statement catches it.
//
//	createdb bb_billing_test
//	goose -dir migrations postgres "$BB_TEST_DATABASE_URL" up
//	go test -tags=integration ./internal/store/... -count=1
package store_test

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

func testPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	url := os.Getenv("BB_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("BB_TEST_DATABASE_URL unset")
	}
	pool, err := pgxpool.New(context.Background(), url)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(pool.Close)
	return pool
}

// newUser inserts a throwaway user and returns its id.
func newUser(t *testing.T, pool *pgxpool.Pool) uuid.UUID {
	t.Helper()
	id := uuid.New()
	_, err := pool.Exec(context.Background(),
		`INSERT INTO users (id, email, plan, quota_bytes)
		 VALUES ($1, $2, 'free', 1099511627776)`,
		id, id.String()+"@test.local")
	if err != nil {
		t.Fatalf("create user: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM users WHERE id = $1`, id)
	})
	return id
}

func planOf(t *testing.T, pool *pgxpool.Pool, uid uuid.UUID) string {
	t.Helper()
	var plan string
	if err := pool.QueryRow(context.Background(),
		`SELECT plan FROM users WHERE id = $1`, uid).Scan(&plan); err != nil {
		t.Fatalf("read plan: %v", err)
	}
	return plan
}

func ptr[T any](v T) *T { return &v }

// upsert mirrors what the webhook handler does for one event.
func upsert(t *testing.T, q *db.Queries, uid uuid.UUID, product, status string,
	expiry time.Time, eventAt time.Time) {
	t.Helper()
	external := uid.String() + ":" + product
	store := "play_store"
	raw := product + ":base"
	err := q.SubscriptionUpsertFromRC(context.Background(), db.SubscriptionUpsertFromRCParams{
		UserID:           uid,
		PlanID:           "premium",
		ExternalID:       &external,
		Status:           status,
		CurrentPeriodEnd: &expiry,
		Store:            &store,
		ProductID:        &raw,
		RcEventAt:        &eventAt,
	})
	if err != nil {
		// This is where 42P10 surfaces if the conflict target is wrong.
		t.Fatalf("SubscriptionUpsertFromRC(%s/%s): %v", product, status, err)
	}
}

func recompute(t *testing.T, q *db.Queries, uid uuid.UUID) {
	t.Helper()
	n, err := q.SubscriptionActiveCountForUser(context.Background(), uid)
	if err != nil {
		t.Fatalf("active count: %v", err)
	}
	plan := "free"
	if n > 0 {
		plan = "premium"
	}
	if err := q.SetUserPlanByID(context.Background(),
		db.SetUserPlanByIDParams{ID: uid, Plan: plan}); err != nil {
		t.Fatalf("set plan: %v", err)
	}
}

// TestPurchaseGrantsAndRefundRevokes is the core money path.
func TestPurchaseGrantsAndRefundRevokes(t *testing.T) {
	pool := testPool(t)
	q := db.New(pool)
	ctx := context.Background()
	uid := newUser(t, pool)

	now := time.Now().UTC()
	future := now.Add(30 * 24 * time.Hour)

	// 1. INITIAL_PURCHASE -> premium
	upsert(t, q, uid, "bytebox_premium_monthly", "active", future, now)
	recompute(t, q, uid)
	if got := planOf(t, pool, uid); got != "premium" {
		t.Fatalf("after purchase plan = %q, want premium", got)
	}

	// 2. RENEWAL with a later event time extends expiry, stays premium.
	later := future.Add(30 * 24 * time.Hour)
	upsert(t, q, uid, "bytebox_premium_monthly", "active", later, now.Add(time.Minute))
	recompute(t, q, uid)
	if got := planOf(t, pool, uid); got != "premium" {
		t.Fatalf("after renewal plan = %q, want premium", got)
	}
	var end time.Time
	if err := pool.QueryRow(ctx,
		`SELECT current_period_end FROM subscriptions WHERE user_id=$1`, uid).Scan(&end); err != nil {
		t.Fatal(err)
	}
	if !end.After(future.Add(-time.Second)) {
		t.Fatalf("renewal did not extend expiry: %v", end)
	}

	// 3. A STALE out-of-order delivery must be a no-op. This is the guard that
	//    stops a backfilled EXPIRATION from clobbering a live renewal.
	upsert(t, q, uid, "bytebox_premium_monthly", "expired", now, now.Add(-time.Hour))
	recompute(t, q, uid)
	if got := planOf(t, pool, uid); got != "premium" {
		t.Fatalf("stale event revoked a live subscription — plan = %q", got)
	}

	// 4. REFUND with a fresh event time revokes immediately.
	upsert(t, q, uid, "bytebox_premium_monthly", "expired", now, now.Add(2*time.Hour))
	recompute(t, q, uid)
	if got := planOf(t, pool, uid); got != "free" {
		t.Fatalf("after refund plan = %q, want free", got)
	}
}

// TestTwoProductsOneStaysLive: cancelling one product while another is live
// must not drop the plan.
func TestTwoProductsOneStaysLive(t *testing.T) {
	pool := testPool(t)
	q := db.New(pool)
	uid := newUser(t, pool)
	now := time.Now().UTC()
	future := now.Add(365 * 24 * time.Hour)

	upsert(t, q, uid, "bytebox_premium_monthly", "active", now.Add(24*time.Hour), now)
	upsert(t, q, uid, "bytebox_premium_yearly", "active", future, now)
	recompute(t, q, uid)
	if got := planOf(t, pool, uid); got != "premium" {
		t.Fatalf("plan = %q", got)
	}

	// Monthly refunded; yearly still live.
	upsert(t, q, uid, "bytebox_premium_monthly", "expired", now, now.Add(time.Hour))
	recompute(t, q, uid)
	if got := planOf(t, pool, uid); got != "premium" {
		t.Fatalf("expiring one product dropped the plan while another was live: %q", got)
	}
}

// TestNullExpiryNeverCountsActive guards the orphan-row hole: a row whose
// expiry never resolved must not pin a user to premium forever.
func TestNullExpiryNeverCountsActive(t *testing.T) {
	pool := testPool(t)
	q := db.New(pool)
	uid := newUser(t, pool)

	external := uid.String() + ":orphan"
	_, err := pool.Exec(context.Background(),
		`INSERT INTO subscriptions (user_id, plan_id, provider, external_id, status, current_period_end)
		 VALUES ($1,'premium','revenuecat',$2,'active',NULL)`, uid, external)
	if err != nil {
		t.Fatal(err)
	}
	n, err := q.SubscriptionActiveCountForUser(context.Background(), uid)
	if err != nil {
		t.Fatal(err)
	}
	if n != 0 {
		t.Fatalf("a NULL-expiry row counted as active (%d) — it can never be revoked by any webhook", n)
	}
}

// TestSweeperDowngradesLapsed is the backstop for a missed EXPIRATION webhook.
func TestSweeperDowngradesLapsed(t *testing.T) {
	pool := testPool(t)
	q := db.New(pool)
	ctx := context.Background()
	uid := newUser(t, pool)

	past := time.Now().UTC().Add(-48 * time.Hour)
	upsert(t, q, uid, "bytebox_premium_yearly", "active", past, past)
	// Simulate the webhook having granted premium, then never revoking.
	if err := q.SetUserPlanByID(ctx, db.SetUserPlanByIDParams{ID: uid, Plan: "premium"}); err != nil {
		t.Fatal(err)
	}

	if err := q.SubscriptionExpireStale(ctx); err != nil {
		t.Fatalf("expire stale: %v", err)
	}
	ids, err := q.SubscriptionsExpiredUserIDs(ctx, 500)
	if err != nil {
		t.Fatalf("list lapsed: %v", err)
	}
	var found bool
	for _, id := range ids {
		if id == uid {
			found = true
		}
	}
	if !found {
		t.Fatal("sweeper did not flag a lapsed subscriber — missed webhooks would grant free premium forever")
	}
	for _, id := range ids {
		if err := q.SetUserPlanByID(ctx, db.SetUserPlanByIDParams{ID: id, Plan: "free"}); err != nil {
			t.Fatal(err)
		}
	}
	if got := planOf(t, pool, uid); got != "free" {
		t.Fatalf("after sweep plan = %q, want free", got)
	}
}

// TestWebhookClaimIsRetryable proves claim-style dedupe: a delivery that failed
// mid-processing can be re-claimed, while a completed one is a true duplicate.
func TestWebhookClaimIsRetryable(t *testing.T) {
	pool := testPool(t)
	q := db.New(pool)
	ctx := context.Background()
	ext := "evt_" + uuid.NewString()
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `DELETE FROM webhook_events WHERE external_id = $1`, ext)
	})

	p := db.WebhookClaimParams{Provider: "revenuecat", ExternalID: ext, Payload: []byte(`{}`)}

	n, err := q.WebhookClaim(ctx, p)
	if err != nil {
		t.Fatalf("claim: %v", err)
	}
	if n != 1 {
		t.Fatalf("first claim returned %d, want 1", n)
	}

	// Processing "failed" — processed_at still NULL, so a retry must re-claim.
	n, err = q.WebhookClaim(ctx, p)
	if err != nil {
		t.Fatal(err)
	}
	if n != 1 {
		t.Fatalf("retry of an unprocessed delivery returned %d, want 1 — the grant would be permanently dropped", n)
	}

	if err := q.WebhookMarkProcessed(ctx, db.WebhookMarkProcessedParams{
		Provider: "revenuecat", ExternalID: ext,
	}); err != nil {
		t.Fatal(err)
	}

	n, err = q.WebhookClaim(ctx, p)
	if err != nil {
		t.Fatal(err)
	}
	if n != 0 {
		t.Fatalf("replay of a processed delivery returned %d, want 0", n)
	}
}
