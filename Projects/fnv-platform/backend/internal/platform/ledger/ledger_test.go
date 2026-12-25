package ledger_test

import (
	"context"
	"errors"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/ledger"
	"github.com/netsphere/fnv-platform/backend/internal/platform/pgtest"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

func post(ctx context.Context, t *testing.T, pool *pgxpool.Pool, ps ...ledger.Posting) error {
	t.Helper()
	tx, err := tenancy.Begin(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if err := ledger.Post(ctx, tx, ps...); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func balance(ctx context.Context, t *testing.T, pool *pgxpool.Pool, a ledger.Account) dec.D {
	t.Helper()
	tx, err := tenancy.Begin(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	b, err := ledger.Balance(ctx, tx, a)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestKhataMathMatchesFormula(t *testing.T) {
	pool := pgtest.Pool(t)
	ctx, _ := pgtest.NewTenant(t, pool)
	vendor := ledger.Account{Kind: ledger.VendorKhata, Key: "V1"}

	// TC-VND-05: opening 5000 + credits 3000 - payment 2000 - adjustment 500 = 5500.
	steps := []struct {
		delta string
		ref   string
	}{
		{"5000", "opening_balance"},
		{"3000", "stock_in_credit"},
		{"-2000", "payment"},
		{"-500", "adjustment_debit"},
	}
	for i, s := range steps {
		if err := post(ctx, t, pool, ledger.Posting{
			Account: vendor, Delta: dec.MustNew(s.delta), RefType: s.ref, RefID: itoa(i),
		}); err != nil {
			t.Fatal(err)
		}
	}
	if got := balance(ctx, t, pool, vendor); !got.Equal(dec.MustNew("5500")) {
		t.Fatalf("khata balance = %s, want 5500", got)
	}
}

func TestKhataAllowsAdvances(t *testing.T) {
	pool := pgtest.Pool(t)
	ctx, _ := pgtest.NewTenant(t, pool)
	vendor := ledger.Account{Kind: ledger.VendorKhata, Key: "V2"}

	// Pay-at-purchase before stock-in: payment posts first, balance goes
	// negative (a genuine advance), then the stock-in credit nets it out.
	if err := post(ctx, t, pool, ledger.Posting{
		Account: vendor, Delta: dec.MustNew("-1500"), RefType: "vendor_payment", RefID: "p1",
	}); err != nil {
		t.Fatalf("advance payment must be allowed: %v", err)
	}
	if got := balance(ctx, t, pool, vendor); !got.Equal(dec.MustNew("-1500")) {
		t.Fatalf("advance balance = %s, want -1500", got)
	}
	if err := post(ctx, t, pool, ledger.Posting{
		Account: vendor, Delta: dec.MustNew("1500"), RefType: "stock_in_credit", RefID: "s1",
	}); err != nil {
		t.Fatal(err)
	}
	if got := balance(ctx, t, pool, vendor); !got.IsZero() {
		t.Fatalf("netted balance = %s, want 0", got)
	}
}

func TestPhysicalBalancesRejectNegative(t *testing.T) {
	pool := pgtest.Pool(t)
	ctx, _ := pgtest.NewTenant(t, pool)
	store := ledger.Account{Kind: ledger.CrateStore, Key: "S1/crate"}

	if err := post(ctx, t, pool, ledger.Posting{
		Account: store, Delta: dec.FromInt(4), RefType: "dispatch", RefID: "d1",
	}); err != nil {
		t.Fatal(err)
	}
	// FR-CRT-05: returning 6 crates against a balance of 4 is rejected and the
	// error carries the current balance.
	err := post(ctx, t, pool, ledger.Posting{
		Account: store, Delta: dec.FromInt(-6), RefType: "crate_return", RefID: "r1",
	})
	var neg ledger.ErrNegativeBalance
	if !errors.As(err, &neg) {
		t.Fatalf("want ErrNegativeBalance, got %v", err)
	}
	if !neg.Current.Equal(dec.FromInt(4)) {
		t.Fatalf("error balance = %s, want 4", neg.Current)
	}
	// The failed posting must leave no trace.
	if got := balance(ctx, t, pool, store); !got.Equal(dec.FromInt(4)) {
		t.Fatalf("balance after rejected posting = %s, want 4", got)
	}
}

func TestAppendOnlyTrigger(t *testing.T) {
	pool := pgtest.Pool(t)
	ctx, tenantID := pgtest.NewTenant(t, pool)
	item := ledger.Account{Kind: ledger.StockItem, Key: "apple/A"}

	if err := post(ctx, t, pool, ledger.Posting{
		Account: item, Delta: dec.MustNew("10.5"), RefType: "stock_in", RefID: "si1",
	}); err != nil {
		t.Fatal(err)
	}
	tx, err := tenancy.Begin(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx,
		`UPDATE ledger_entries SET delta = 999 WHERE tenant_id = $1`, tenantID); err == nil {
		t.Fatal("ledger entry UPDATE must be blocked by trigger")
	}
}

func TestConcurrentPostingsSerialize(t *testing.T) {
	pool := pgtest.Pool(t)
	ctx, _ := pgtest.NewTenant(t, pool)
	item := ledger.Account{Kind: ledger.StockItem, Key: "beans/A"}

	// TC-NFR-11 (scaled down): 50 parallel postings against one account; the
	// final balance must equal the exact sum with no lost updates.
	const n = 50
	var wg sync.WaitGroup
	errs := make(chan error, n)
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			errs <- post(ctx, t, pool, ledger.Posting{
				Account: item, Delta: dec.FromInt(1), RefType: "stock_in", RefID: itoa(i),
			})
		}(i)
	}
	wg.Wait()
	close(errs)
	for e := range errs {
		if e != nil {
			t.Fatal(e)
		}
	}
	if got := balance(ctx, t, pool, item); !got.Equal(dec.FromInt(n)) {
		t.Fatalf("balance = %s, want %d", got, n)
	}

	// Verify: cached balances must be reproducible from entries alone.
	tx, err := tenancy.Begin(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	drifts, err := ledger.Verify(ctx, tx)
	if err != nil {
		t.Fatal(err)
	}
	if len(drifts) != 0 {
		t.Fatalf("ledger drift detected: %+v", drifts)
	}
}

func TestTenantIsolationOnLedger(t *testing.T) {
	pool := pgtest.Pool(t)
	ctxA, _ := pgtest.NewTenant(t, pool)
	ctxB, _ := pgtest.NewTenant(t, pool)
	acct := ledger.Account{Kind: ledger.VendorKhata, Key: "V-shared-key"}

	if err := post(ctxA, t, pool, ledger.Posting{
		Account: acct, Delta: dec.MustNew("777"), RefType: "stock_in_credit", RefID: "x",
	}); err != nil {
		t.Fatal(err)
	}
	// Tenant B sees zero for the same account key.
	if got := balance(ctxB, t, pool, acct); !got.IsZero() {
		t.Fatalf("tenant B sees tenant A balance: %s", got)
	}
}

func itoa(i int) string {
	return string(rune('a'+i%26)) + "-" + string(rune('0'+(i/26)%10))
}
