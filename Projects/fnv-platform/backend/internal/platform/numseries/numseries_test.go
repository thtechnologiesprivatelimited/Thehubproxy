package numseries_test

import (
	"sort"
	"sync"
	"testing"

	"github.com/netsphere/fnv-platform/backend/internal/platform/numseries"
	"github.com/netsphere/fnv-platform/backend/internal/platform/pgtest"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

func TestGaplessAllocation(t *testing.T) {
	pool := pgtest.Pool(t)
	ctx, _ := pgtest.NewTenant(t, pool)

	// TC-INV-02 semantics: a rolled-back allocation (discarded draft) does not
	// consume a number; committed allocations are strictly sequential.
	tx, err := tenancy.Begin(ctx, pool)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := numseries.Allocate(ctx, tx, "invoice/FLIPKART", "FY26-27/INV-"); err != nil {
		t.Fatal(err)
	}
	_ = tx.Rollback(ctx) // discarded draft

	var got []int64
	for i := 0; i < 3; i++ {
		tx, err := tenancy.Begin(ctx, pool)
		if err != nil {
			t.Fatal(err)
		}
		n, formatted, err := numseries.Allocate(ctx, tx, "invoice/FLIPKART", "FY26-27/INV-")
		if err != nil {
			t.Fatal(err)
		}
		if err := tx.Commit(ctx); err != nil {
			t.Fatal(err)
		}
		got = append(got, n)
		if i == 0 && formatted != "FY26-27/INV-000001" {
			t.Fatalf("first formatted number = %q", formatted)
		}
	}
	for i, n := range got {
		if n != int64(i+1) {
			t.Fatalf("sequence with gap: %v", got)
		}
	}
}

func TestConcurrentAllocationsAreUnique(t *testing.T) {
	pool := pgtest.Pool(t)
	ctx, _ := pgtest.NewTenant(t, pool)

	const n = 30
	var mu sync.Mutex
	var nums []int64
	var wg sync.WaitGroup
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			tx, err := tenancy.Begin(ctx, pool)
			if err != nil {
				t.Error(err)
				return
			}
			num, _, err := numseries.Allocate(ctx, tx, "invoice/BLINKIT", "BLK-")
			if err != nil {
				_ = tx.Rollback(ctx)
				t.Error(err)
				return
			}
			if err := tx.Commit(ctx); err != nil {
				t.Error(err)
				return
			}
			mu.Lock()
			nums = append(nums, num)
			mu.Unlock()
		}()
	}
	wg.Wait()

	sort.Slice(nums, func(i, j int) bool { return nums[i] < nums[j] })
	if len(nums) != n {
		t.Fatalf("got %d numbers, want %d", len(nums), n)
	}
	for i, num := range nums {
		if num != int64(i+1) {
			t.Fatalf("non-sequential under concurrency: %v", nums)
		}
	}
}
