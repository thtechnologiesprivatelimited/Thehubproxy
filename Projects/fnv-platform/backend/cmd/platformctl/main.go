// platformctl is the platform-operator CLI (FR-TEN-05): apply migrations and
// create tenants with their core roles and initial Admin. Tenant creation is
// deliberately NOT an API surface for tenant admins — it is restricted to the
// platform operator (SRS Section 4.2 note on M17).
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"os"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/netsphere/fnv-platform/backend/internal/modules/chn"
	"github.com/netsphere/fnv-platform/backend/internal/platform/auth"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenantcfg"
	"github.com/netsphere/fnv-platform/backend/migrations"
)

func main() {
	log.SetFlags(0)
	if len(os.Args) < 2 {
		usage()
	}
	switch os.Args[1] {
	case "migrate":
		runMigrate(os.Args[2:])
	case "create-tenant":
		runCreateTenant(os.Args[2:])
	default:
		usage()
	}
}

func usage() {
	fmt.Fprintln(os.Stderr, `usage:
  platformctl migrate       --dsn <postgres-url>
  platformctl create-tenant --dsn <postgres-url> --name <business> --admin-name <n> --admin-phone <p> --admin-password <pw> [--color <hex>]`)
	os.Exit(2)
}

func runMigrate(args []string) {
	fs := flag.NewFlagSet("migrate", flag.ExitOnError)
	dsn := fs.String("dsn", os.Getenv("DATABASE_URL"), "postgres connection string")
	_ = fs.Parse(args)
	pool := mustPool(*dsn)
	defer pool.Close()
	if err := migrations.Apply(context.Background(), pool); err != nil {
		log.Fatalf("migrate: %v", err)
	}
	log.Print("migrations applied")
}

func runCreateTenant(args []string) {
	fs := flag.NewFlagSet("create-tenant", flag.ExitOnError)
	dsn := fs.String("dsn", os.Getenv("DATABASE_URL"), "postgres connection string")
	name := fs.String("name", "", "business name")
	adminName := fs.String("admin-name", "", "initial admin's name")
	adminPhone := fs.String("admin-phone", "", "initial admin's phone (login)")
	adminPassword := fs.String("admin-password", "", "initial admin's password")
	color := fs.String("color", "#0F6E56", "brand primary color")
	_ = fs.Parse(args)

	if *name == "" || *adminName == "" || *adminPhone == "" || *adminPassword == "" {
		usage()
	}

	pool := mustPool(*dsn)
	defer pool.Close()
	ctx := context.Background()

	hash, err := auth.HashPassword(*adminPassword)
	if err != nil {
		log.Fatalf("hash: %v", err)
	}

	tx, err := tenancy.BeginPlatform(ctx, pool)
	if err != nil {
		log.Fatalf("begin: %v", err)
	}
	defer tx.Rollback(ctx)

	tenantID := uuid.New()
	branding, _ := json.Marshal(tenantcfg.Branding{BusinessName: *name, PrimaryColor: *color})
	config, _ := json.Marshal(tenantcfg.Defaults())
	if _, err := tx.Exec(ctx, `
		INSERT INTO tenants (id, name, branding, config) VALUES ($1, $2, $3, $4)`,
		tenantID, *name, branding, config); err != nil {
		log.Fatalf("tenant: %v", err)
	}

	// Seed the immutable core roles from the SRS 4.2 matrix (Gatekeeper joined
	// them in migration 0037, which back-fills existing tenants).
	roleIDs := map[string]uuid.UUID{}
	for roleName, perms := range rbac.CoreRoles() {
		id := uuid.New()
		roleIDs[roleName] = id
		permsJSON, _ := json.Marshal(perms)
		if _, err := tx.Exec(ctx, `
			INSERT INTO roles (tenant_id, id, name, is_core, permissions)
			VALUES ($1, $2, $3, TRUE, $4)`,
			tenantID, id, roleName, permsJSON); err != nil {
			log.Fatalf("role %s: %v", roleName, err)
		}
	}

	adminID := uuid.New()
	if _, err := tx.Exec(ctx, `
		INSERT INTO users (tenant_id, id, name, phone, password_hash, role_id)
		VALUES ($1, $2, $3, $4, $5, $6)`,
		tenantID, adminID, *adminName, *adminPhone, hash, roleIDs[rbac.RoleAdmin]); err != nil {
		log.Fatalf("admin user: %v", err)
	}

	// Preconfigured marketplaces ship with every tenant (FR-CHN-02).
	if err := chn.Seed(ctx, tx, tenantID); err != nil {
		log.Fatalf("channel seed: %v", err)
	}

	if err := tx.Commit(ctx); err != nil {
		log.Fatalf("commit: %v", err)
	}
	log.Printf("tenant created\n  tenant_id: %s\n  admin_id:  %s\n  login:     %s", tenantID, adminID, *adminPhone)
}

func mustPool(dsn string) *pgxpool.Pool {
	if dsn == "" {
		log.Fatal("--dsn or DATABASE_URL is required")
	}
	pool, err := pgxpool.New(context.Background(), dsn)
	if err != nil {
		log.Fatalf("db: %v", err)
	}
	return pool
}
