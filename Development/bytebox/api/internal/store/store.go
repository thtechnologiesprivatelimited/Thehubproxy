// Package store wraps the sqlc-generated queries and the pgx pool.
// Status/type columns are TEXT + CHECK (not native enums), so no per-connection
// type registration is needed — the pool is plain.
package store

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5/pgxpool"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

type Store struct {
	Pool *pgxpool.Pool
	Q    *db.Queries
}

func New(pool *pgxpool.Pool) *Store {
	return &Store{Pool: pool, Q: db.New(pool)}
}

func NewPool(ctx context.Context, dsn string) (*pgxpool.Pool, error) {
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		return nil, fmt.Errorf("store: parse dsn: %w", err)
	}
	return pgxpool.NewWithConfig(ctx, cfg)
}

// WithTx runs fn inside a transaction with a transactional Queries handle.
func (s *Store) WithTx(ctx context.Context, fn func(q *db.Queries) error) error {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("store: begin: %w", err)
	}
	defer tx.Rollback(ctx) //nolint:errcheck

	if err := fn(s.Q.WithTx(tx)); err != nil {
		return err
	}
	return tx.Commit(ctx)
}
