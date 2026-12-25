// The REST API server (SRS Section 10). M0 walking skeleton: health, auth
// (login/refresh), /me with branding. Business modules register their routes
// here as milestones land.
package main

import (
	"context"
	"log"
	"net/http"
	"os"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/modules/anl"
	"github.com/netsphere/fnv-platform/backend/internal/modules/bar"
	"github.com/netsphere/fnv-platform/backend/internal/modules/chn"
	"github.com/netsphere/fnv-platform/backend/internal/modules/crm"
	"github.com/netsphere/fnv-platform/backend/internal/modules/crt"
	"github.com/netsphere/fnv-platform/backend/internal/modules/dsp"
	"github.com/netsphere/fnv-platform/backend/internal/modules/grd"
	"github.com/netsphere/fnv-platform/backend/internal/modules/ind"
	"github.com/netsphere/fnv-platform/backend/internal/modules/inv"
	"github.com/netsphere/fnv-platform/backend/internal/modules/itm"
	"github.com/netsphere/fnv-platform/backend/internal/modules/media"
	"github.com/netsphere/fnv-platform/backend/internal/modules/pck"
	"github.com/netsphere/fnv-platform/backend/internal/modules/prc"
	"github.com/netsphere/fnv-platform/backend/internal/modules/pur"
	"github.com/netsphere/fnv-platform/backend/internal/modules/rtv"
	"github.com/netsphere/fnv-platform/backend/internal/modules/seg"
	"github.com/netsphere/fnv-platform/backend/internal/modules/stk"
	"github.com/netsphere/fnv-platform/backend/internal/modules/ten"
	"github.com/netsphere/fnv-platform/backend/internal/modules/usr"
	"github.com/netsphere/fnv-platform/backend/internal/modules/vnd"
	"github.com/netsphere/fnv-platform/backend/internal/platform/idem"
	"github.com/netsphere/fnv-platform/backend/internal/platform/storage"
	"github.com/netsphere/fnv-platform/backend/migrations"
)

func main() {
	dbURL := os.Getenv("DATABASE_URL")
	if dbURL == "" {
		log.Fatal("DATABASE_URL is required")
	}
	secret := []byte(os.Getenv("JWT_SECRET"))
	if len(secret) < 32 {
		log.Fatal("JWT_SECRET of at least 32 bytes is required")
	}
	addr := ":" + envOr("PORT", "8080")

	ctx := context.Background()

	// Migrations need DDL; serving does not. Running the API as an owner or
	// superuser makes every RLS policy inert (a superuser has rolbypassrls, and
	// without FORCE even a plain owner skips them), which silently reduces
	// tenant isolation to the per-handler current_tenant() predicates alone.
	//
	// So DDL runs on its own short-lived connection under MIGRATE_DATABASE_URL,
	// and the pool that serves requests uses DATABASE_URL, which should name a
	// role with DML only and no BYPASSRLS. When MIGRATE_DATABASE_URL is unset
	// the two are the same connection — the previous behaviour, kept so a
	// single-role deployment still works.
	if os.Getenv("AUTO_MIGRATE") == "1" {
		migrateURL := envOr("MIGRATE_DATABASE_URL", dbURL)
		migratePool, err := pgxpool.New(ctx, migrateURL)
		if err != nil {
			log.Fatalf("migrate db: %v", err)
		}
		if err := migrations.Apply(ctx, migratePool); err != nil {
			migratePool.Close()
			log.Fatalf("migrations: %v", err)
		}
		migratePool.Close()
		log.Print("migrations applied")
	}

	pool, err := pgxpool.New(ctx, dbURL)
	if err != nil {
		log.Fatalf("db: %v", err)
	}
	defer pool.Close()

	// Say so in the log rather than serve with isolation quietly disabled.
	warnIfRLSBypassed(ctx, pool)

	reg := httpapi.NewRegistrar(
		httpapi.AuthMiddleware(secret, pool),
		idem.Middleware(pool),
	)
	httpapi.RegisterAuthRoutes(reg, pool, secret)

	deps := modules.Deps{Pool: pool}
	chn.Register(reg, deps)
	itm.Register(reg, deps)
	vnd.Register(reg, deps)
	ind.Register(reg, deps)
	pur.Register(reg, deps)
	// Built before the modules that need it: the goods-in gate stores its proof
	// through the same backend as the other evidence.
	mediaStore, err := storage.NewFS(os.Getenv("MEDIA_ROOT"))
	if err != nil {
		log.Fatalf("media storage: %v", err)
	}
	stk.Register(reg, deps, mediaStore)
	grd.Register(reg, deps)
	prc.Register(reg, deps)
	crt.Register(reg, deps)
	pck.Register(reg, deps)
	seg.Register(reg, deps)
	bar.Register(reg, deps)
	dsp.Register(reg, deps)
	rtv.Register(reg, deps)
	inv.Register(reg, deps)
	usr.Register(reg, deps)
	ten.Register(reg, deps)
	anl.Register(reg, deps)
	crm.Register(reg, deps)

	media.Register(reg, deps, mediaStore, dsp.DispatchOwner(deps, "dispatchID"))

	srv := &http.Server{
		Addr:              addr,
		Handler:           reg.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}
	log.Printf("api listening on %s (%d routes)", addr, len(reg.Manifest()))
	if err := srv.ListenAndServe(); err != nil {
		log.Fatal(err)
	}
}

func envOr(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

// warnIfRLSBypassed reports at boot whether the serving role can see through
// row-level security. A superuser (or a role with BYPASSRLS) makes every
// policy inert, so tenant isolation would rest entirely on each handler
// remembering its current_tenant() predicate — true today, but one missed
// WHERE clause from a cross-tenant read. Logged loudly rather than fatal so an
// existing single-role deployment still boots.
func warnIfRLSBypassed(ctx context.Context, pool *pgxpool.Pool) {
	var name string
	var super, bypass bool
	if err := pool.QueryRow(ctx, `
		SELECT current_user, rolsuper, rolbypassrls
		FROM pg_roles WHERE rolname = current_user`).Scan(&name, &super, &bypass); err != nil {
		log.Printf("WARNING: could not determine whether the serving role bypasses RLS: %v", err)
		return
	}
	if super || bypass {
		log.Printf("WARNING: serving as %q (superuser=%v bypassrls=%v) — ROW LEVEL SECURITY IS INERT. "+
			"Tenant isolation depends solely on handler predicates. Point DATABASE_URL at a DML-only "+
			"role and use MIGRATE_DATABASE_URL for DDL.", name, super, bypass)
		return
	}
	log.Printf("serving as %q; row-level security is in force", name)
}
