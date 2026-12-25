package httpapi

import (
	"context"
	"net/http"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/netsphere/fnv-platform/backend/internal/platform/auth"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

// Identity is the authenticated caller: user, role permissions, and tenant.
type Identity struct {
	UserID      uuid.UUID
	RoleID      uuid.UUID
	PermV       int
	Permissions rbac.Permissions
}

type identityKey struct{}

func IdentityFromContext(ctx context.Context) (Identity, bool) {
	id, ok := ctx.Value(identityKey{}).(Identity)
	return id, ok
}

// AuthMiddleware parses the bearer token, verifies the user's perm_v and
// status against the database ON EVERY REQUEST (no cache: FR-USR-05 demands
// deactivation revoke access immediately, and a permission cache keyed by the
// token's own perm_v would keep serving revoked tokens), loads the role's
// permission set, and installs Identity + tenant Scope on the request
// context.
func AuthMiddleware(secret []byte, pool *pgxpool.Pool) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			raw := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
			if raw == "" || raw == r.Header.Get("Authorization") {
				WriteError(w, http.StatusUnauthorized, "missing bearer token")
				return
			}
			claims, err := auth.ParseAccessToken(secret, raw)
			if err != nil {
				WriteError(w, http.StatusUnauthorized, "invalid token")
				return
			}
			userID, err := uuid.Parse(claims.Subject)
			if err != nil {
				WriteError(w, http.StatusUnauthorized, "invalid token subject")
				return
			}

			ctx := tenancy.WithScope(r.Context(), tenancy.Scope{TenantID: claims.TID})

			perms, err := loadPermissions(ctx, pool, claims, userID)
			if err != nil {
				WriteError(w, http.StatusUnauthorized, "session no longer valid")
				return
			}

			ctx = context.WithValue(ctx, identityKey{}, Identity{
				UserID:      userID,
				RoleID:      claims.RoleID,
				PermV:       claims.PermV,
				Permissions: perms,
			})
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
}

func loadPermissions(ctx context.Context, pool *pgxpool.Pool, claims *auth.Claims, userID uuid.UUID) (rbac.Permissions, error) {
	tx, err := tenancy.Begin(ctx, pool)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	// The WHERE clause re-checks status and perm_v exactly as before, so a
	// bumped perm_v or a deactivated user still invalidates every previously
	// issued token, and the identity is still keyed on the PRIMARY role.
	//
	// What changed (request #11) is the permissions themselves: they are the
	// union across every role the user holds. The primary role is seeded
	// directly rather than being read out of user_roles, so a user whose set
	// somehow lost its rows keeps the access their primary role grants instead
	// of being locked out — and because the primary is always a member of the
	// set anyway, seeding from it widens nothing.
	var primaryJSON, extraJSON []byte
	err = tx.QueryRow(ctx, `
		SELECT pr.permissions,
		       COALESCE(json_agg(r.permissions) FILTER (WHERE r.id IS NOT NULL), '[]')
		FROM users u
		JOIN roles pr ON pr.tenant_id = u.tenant_id AND pr.id = u.role_id
		LEFT JOIN user_roles ur ON ur.tenant_id = u.tenant_id AND ur.user_id = u.id
		LEFT JOIN roles r ON r.tenant_id = ur.tenant_id AND r.id = ur.role_id
		WHERE u.tenant_id = current_tenant() AND u.id = $1 AND u.role_id = $2
		  AND u.perm_v = $3 AND u.status = 'active'
		GROUP BY pr.permissions`,
		userID, claims.RoleID, claims.PermV).Scan(&primaryJSON, &extraJSON)
	if err != nil {
		return nil, err
	}
	return unionPermissions(primaryJSON, extraJSON)
}

// unionPermissions merges a primary role's permissions with every other role
// the user holds, taking the HIGHEST level per module. rbac.Level is an ordered
// iota (None < Read < WriteOwn < Write < Full), so the larger value is the
// wider access and a per-module max is the union: a packer who also drives ends
// up with PCK:Full and DSP:WriteOwn, not one or the other.
func unionPermissions(primaryJSON, extraJSON []byte) (rbac.Permissions, error) {
	var primary rbac.Permissions
	if err := permsUnmarshal(primaryJSON, &primary); err != nil {
		return nil, err
	}
	var extras []rbac.Permissions
	if len(extraJSON) > 0 {
		if err := permsUnmarshal(extraJSON, &extras); err != nil {
			return nil, err
		}
	}
	out := rbac.Permissions{}
	for module, level := range primary {
		out[module] = level
	}
	for _, one := range extras {
		for module, level := range one {
			if level > out[module] {
				out[module] = level
			}
		}
	}
	return out, nil
}
