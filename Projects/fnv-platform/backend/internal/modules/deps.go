// Package modules defines the dependency container passed to every business
// module's Register function. Adding a module = one package with
// Register(reg, deps) wired in cmd/api — no core edits.
package modules

import "github.com/jackc/pgx/v5/pgxpool"

type Deps struct {
	Pool *pgxpool.Pool
}
