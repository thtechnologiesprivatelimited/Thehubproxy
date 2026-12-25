// Package ledger is the shared append-only posting engine behind the three
// business ledgers: stock per item+grade, vendor khata, and crate/box
// balances (FR-STK-04/05, FR-VND-05, FR-CRT-01/02). Postings serialize per
// account via a row lock on ledger_accounts (FR-NFR-17); balances are the
// signed sum of entries, with the cached balance maintained in the same
// transaction and verifiable from entries alone.
package ledger

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

type Kind string

const (
	// StockItem key: "{item_id}/{grade}" where grade is A, B, or U (ungraded).
	StockItem Kind = "stock_item"
	// VendorKhata key: "{vendor_id}". Amounts, 2 dp. May go negative: an
	// at-purchase payment before stock-in is a genuine vendor advance.
	VendorKhata Kind = "vendor_khata"
	// CrateVendor key: "{vendor_id}/{asset_type}". Whole units owed to vendors.
	CrateVendor Kind = "crate_vendor"
	// CrateStore key: "{store_id}/{asset_type}". Whole units at stores.
	CrateStore Kind = "crate_store"
)

// allowNegative is the per-kind balance policy: physical balances (stock on
// hand, crates outstanding) can never go below zero (FR-CRT-05); the khata is
// a money account and may (advances).
var allowNegative = map[Kind]bool{
	StockItem:   false,
	VendorKhata: true,
	CrateVendor: false,
	CrateStore:  false,
}

type Account struct {
	Kind Kind
	Key  string
}

type Posting struct {
	Account   Account
	Delta     dec.D
	RefType   string
	RefID     string
	Meta      map[string]any
	CreatedBy uuid.UUID
}

// ErrNegativeBalance carries the current balance so callers can surface it in
// the user-facing error (FR-CRT-05: "the error shows the current balance").
type ErrNegativeBalance struct {
	Account Account
	Current dec.D
	Delta   dec.D
}

func (e ErrNegativeBalance) Error() string {
	return fmt.Sprintf("ledger: %s/%s balance %s cannot absorb %s",
		e.Account.Kind, e.Account.Key, e.Current, e.Delta)
}

var ErrEmptyPosting = errors.New("ledger: no postings")

// Post applies postings atomically inside the caller's transaction. Accounts
// are locked in deterministic order to prevent deadlocks between concurrent
// multi-account postings.
func Post(ctx context.Context, tx pgx.Tx, postings ...Posting) error {
	if len(postings) == 0 {
		return ErrEmptyPosting
	}
	scope, err := tenancy.FromContext(ctx)
	if err != nil {
		return err
	}

	ordered := make([]Posting, len(postings))
	copy(ordered, postings)
	sortPostings(ordered)

	for _, p := range ordered {
		if _, err := tx.Exec(ctx, `
			INSERT INTO ledger_accounts (tenant_id, kind, key)
			VALUES ($1, $2, $3)
			ON CONFLICT (tenant_id, kind, key) DO NOTHING`,
			scope.TenantID, p.Account.Kind, p.Account.Key); err != nil {
			return err
		}

		var current dec.D
		if err := tx.QueryRow(ctx, `
			SELECT cached_balance FROM ledger_accounts
			WHERE tenant_id = $1 AND kind = $2 AND key = $3
			FOR UPDATE`,
			scope.TenantID, p.Account.Kind, p.Account.Key).Scan(&current); err != nil {
			return err
		}

		next := current.Add(p.Delta)
		if next.IsNegative() && !allowNegative[p.Account.Kind] {
			return ErrNegativeBalance{Account: p.Account, Current: current, Delta: p.Delta}
		}

		var createdBy any
		if p.CreatedBy != uuid.Nil {
			createdBy = p.CreatedBy
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO ledger_entries (tenant_id, id, kind, key, delta, ref_type, ref_id, meta, created_by)
			VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8, '{}'::jsonb), $9)`,
			scope.TenantID, uuid.New(), p.Account.Kind, p.Account.Key,
			p.Delta, p.RefType, p.RefID, p.Meta, createdBy); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
			UPDATE ledger_accounts SET cached_balance = $4, updated_at = now()
			WHERE tenant_id = $1 AND kind = $2 AND key = $3`,
			scope.TenantID, p.Account.Kind, p.Account.Key, next); err != nil {
			return err
		}
	}
	return nil
}

// LockBalance takes the per-account row lock and returns the current balance,
// creating a zero-balance account row if none exists. Callers that must
// check-then-reserve without posting (segregation reserving against packed
// stock, ADR 0005) use this so they serialize on the very same row the eventual
// posting will lock — two concurrent reservers cannot both read a stale balance.
func LockBalance(ctx context.Context, tx pgx.Tx, a Account) (dec.D, error) {
	scope, err := tenancy.FromContext(ctx)
	if err != nil {
		return dec.Zero, err
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO ledger_accounts (tenant_id, kind, key)
		VALUES ($1, $2, $3)
		ON CONFLICT (tenant_id, kind, key) DO NOTHING`,
		scope.TenantID, a.Kind, a.Key); err != nil {
		return dec.Zero, err
	}
	var b dec.D
	err = tx.QueryRow(ctx, `
		SELECT cached_balance FROM ledger_accounts
		WHERE tenant_id = $1 AND kind = $2 AND key = $3
		FOR UPDATE`, scope.TenantID, a.Kind, a.Key).Scan(&b)
	return b, err
}

// Balance reads the cached balance; it equals the entry sum at all times
// because both are written under the account row lock.
func Balance(ctx context.Context, tx pgx.Tx, a Account) (dec.D, error) {
	scope, err := tenancy.FromContext(ctx)
	if err != nil {
		return dec.Zero, err
	}
	var b dec.D
	err = tx.QueryRow(ctx, `
		SELECT cached_balance FROM ledger_accounts
		WHERE tenant_id = $1 AND kind = $2 AND key = $3`,
		scope.TenantID, a.Kind, a.Key).Scan(&b)
	if errors.Is(err, pgx.ErrNoRows) {
		return dec.Zero, nil
	}
	return b, err
}

// Drift is one account whose cached balance disagrees with its entry sum.
type Drift struct {
	Account Account
	Cached  dec.D
	Summed  dec.D
}

// Verify recomputes every account balance from entries alone and returns any
// drift (nightly ledger.verify job and the test-suite invariant).
func Verify(ctx context.Context, tx pgx.Tx) ([]Drift, error) {
	scope, err := tenancy.FromContext(ctx)
	if err != nil {
		return nil, err
	}
	rows, err := tx.Query(ctx, `
		SELECT a.kind, a.key, a.cached_balance, COALESCE(s.total, 0)
		FROM ledger_accounts a
		LEFT JOIN (
			SELECT kind, key, SUM(delta) AS total
			FROM ledger_entries WHERE tenant_id = $1
			GROUP BY kind, key
		) s ON s.kind = a.kind AND s.key = a.key
		WHERE a.tenant_id = $1`, scope.TenantID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var drifts []Drift
	for rows.Next() {
		var kind, key string
		var cached, summed dec.D
		if err := rows.Scan(&kind, &key, &cached, &summed); err != nil {
			return nil, err
		}
		if !cached.Equal(summed) {
			drifts = append(drifts, Drift{
				Account: Account{Kind: Kind(kind), Key: key},
				Cached:  cached,
				Summed:  summed,
			})
		}
	}
	return drifts, rows.Err()
}

func sortPostings(ps []Posting) {
	for i := 1; i < len(ps); i++ {
		for j := i; j > 0 && postingLess(ps[j], ps[j-1]); j-- {
			ps[j], ps[j-1] = ps[j-1], ps[j]
		}
	}
}

func postingLess(a, b Posting) bool {
	if a.Account.Kind != b.Account.Kind {
		return a.Account.Kind < b.Account.Kind
	}
	return a.Account.Key < b.Account.Key
}
