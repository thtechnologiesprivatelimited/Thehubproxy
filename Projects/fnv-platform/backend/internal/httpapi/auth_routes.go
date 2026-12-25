package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/netsphere/fnv-platform/backend/internal/platform/auth"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenantcfg"
)

const refreshTokenTTL = 30 * 24 * time.Hour

type userRow struct {
	TenantID uuid.UUID
	ID       uuid.UUID
	Name     string
	Phone    string
	Hash     *string
	RoleID   uuid.UUID
	RoleName string
	PermV    int
	Perms    rbac.Permissions
}

// RegisterAuthRoutes wires the public auth surface: login, refresh, and the
// authenticated /me. OTP login is a Phase-1 follow-up once the SMS provider
// is picked (M0 spike); password login works end to end.
func RegisterAuthRoutes(reg *Registrar, pool *pgxpool.Pool, secret []byte) {
	reg.Handle(Route{
		Method: http.MethodPost, Pattern: "/auth/login", Public: true,
		Handler: loginHandler(pool, secret),
	})
	reg.Handle(Route{
		Method: http.MethodPost, Pattern: "/auth/refresh", Public: true,
		Handler: refreshHandler(pool, secret),
	})
	reg.Handle(Route{
		Method: http.MethodGet, Pattern: "/health", Public: true,
		Handler: func(w http.ResponseWriter, r *http.Request) {
			WriteJSON(w, http.StatusOK, map[string]string{"status": "ok"})
		},
	})
	reg.Handle(Route{
		Method: http.MethodGet, Pattern: "/me", Module: rbac.USR, Need: rbac.None,
		Handler: meHandler(pool),
	})
}

func loginHandler(pool *pgxpool.Pool, secret []byte) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Phone    string `json:"phone"`
			Password string `json:"password"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Phone == "" || req.Password == "" {
			WriteError(w, http.StatusBadRequest, "phone and password are required")
			return
		}

		ctx := r.Context()
		// Login precedes tenant scope; the lookup runs as a platform
		// operation over the global phone index.
		tx, err := tenancy.BeginPlatform(ctx, pool)
		if err != nil {
			WriteError(w, http.StatusInternalServerError, "login failed")
			return
		}
		defer tx.Rollback(ctx)

		// The permissions returned here are what the client uses to decide which
		// screens exist, so they must be the same union AuthMiddleware enforces
		// (request #11) — otherwise a packer who also drives logs in and the
		// dispatch tab is missing even though the API would allow it.
		rows, err := tx.Query(ctx, `
			SELECT u.tenant_id, u.id, u.name, u.phone, u.password_hash, u.role_id, pr.name, u.perm_v,
			       pr.permissions,
			       COALESCE(json_agg(r.permissions) FILTER (WHERE r.id IS NOT NULL), '[]')
			FROM users u
			JOIN roles pr ON pr.tenant_id = u.tenant_id AND pr.id = u.role_id
			LEFT JOIN user_roles ur ON ur.tenant_id = u.tenant_id AND ur.user_id = u.id
			LEFT JOIN roles r ON r.tenant_id = ur.tenant_id AND r.id = ur.role_id
			WHERE u.phone = $1 AND u.status = 'active'
			GROUP BY u.tenant_id, u.id, u.name, u.phone, u.password_hash, u.role_id, pr.name,
			         u.perm_v, pr.permissions`, req.Phone)
		if err != nil {
			WriteError(w, http.StatusInternalServerError, "login failed")
			return
		}
		var candidates []userRow
		for rows.Next() {
			var u userRow
			var permsJSON, extraJSON []byte
			// 10 cols / 10 scans.
			if err := rows.Scan(&u.TenantID, &u.ID, &u.Name, &u.Phone, &u.Hash, &u.RoleID, &u.RoleName,
				&u.PermV, &permsJSON, &extraJSON); err != nil {
				rows.Close()
				WriteError(w, http.StatusInternalServerError, "login failed")
				return
			}
			perms, err := unionPermissions(permsJSON, extraJSON)
			if err != nil {
				rows.Close()
				WriteError(w, http.StatusInternalServerError, "login failed")
				return
			}
			u.Perms = perms
			candidates = append(candidates, u)
		}
		rows.Close()

		if len(candidates) == 0 {
			WriteError(w, http.StatusUnauthorized, "invalid phone or password")
			return
		}
		if len(candidates) > 1 {
			// Same phone on two tenants: disambiguation UI arrives with the
			// operator console; until then this is a setup-time conflict.
			WriteError(w, http.StatusConflict, "phone registered with more than one business; contact the platform operator")
			return
		}
		u := candidates[0]
		if u.Hash == nil || auth.VerifyPassword(req.Password, *u.Hash) != nil {
			WriteError(w, http.StatusUnauthorized, "invalid phone or password")
			return
		}

		access, err := auth.IssueAccessToken(secret, u.ID, u.RoleID, u.TenantID, u.PermV, time.Now())
		if err != nil {
			WriteError(w, http.StatusInternalServerError, "login failed")
			return
		}
		refresh, digest, err := auth.NewRefreshToken()
		if err != nil {
			WriteError(w, http.StatusInternalServerError, "login failed")
			return
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO refresh_tokens (tenant_id, id, user_id, token_digest, expires_at)
			VALUES ($1, $2, $3, $4, $5)`,
			u.TenantID, uuid.New(), u.ID, digest, time.Now().Add(refreshTokenTTL)); err != nil {
			WriteError(w, http.StatusInternalServerError, "login failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			WriteError(w, http.StatusInternalServerError, "login failed")
			return
		}

		WriteJSON(w, http.StatusOK, map[string]any{
			"accessToken":  access,
			"refreshToken": refresh,
			"user": map[string]any{
				"id":          u.ID,
				"name":        u.Name,
				"phone":       u.Phone,
				"role":        u.RoleName,
				"permissions": u.Perms,
			},
		})
	}
}

func refreshHandler(pool *pgxpool.Pool, secret []byte) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			RefreshToken string `json:"refreshToken"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.RefreshToken == "" {
			WriteError(w, http.StatusBadRequest, "refreshToken is required")
			return
		}
		digest := auth.HashRefreshToken(req.RefreshToken)

		ctx := r.Context()
		tx, err := tenancy.BeginPlatform(ctx, pool)
		if err != nil {
			WriteError(w, http.StatusInternalServerError, "refresh failed")
			return
		}
		defer tx.Rollback(ctx)

		var tenantID, tokenID, userID uuid.UUID
		var expiresAt time.Time
		var rotatedAt *time.Time
		err = tx.QueryRow(ctx, `
			SELECT tenant_id, id, user_id, expires_at, rotated_at
			FROM refresh_tokens WHERE token_digest = $1`, digest,
		).Scan(&tenantID, &tokenID, &userID, &expiresAt, &rotatedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			WriteError(w, http.StatusUnauthorized, "invalid refresh token")
			return
		}
		if err != nil {
			WriteError(w, http.StatusInternalServerError, "refresh failed")
			return
		}
		// Reuse of a rotated token or an expired token is rejected; rotation
		// on every use per FR-NFR-16.
		if rotatedAt != nil || time.Now().After(expiresAt) {
			WriteError(w, http.StatusUnauthorized, "refresh token no longer valid")
			return
		}

		var roleID uuid.UUID
		var permV int
		err = tx.QueryRow(ctx, `
			SELECT role_id, perm_v FROM users
			WHERE tenant_id = $1 AND id = $2 AND status = 'active'`,
			tenantID, userID).Scan(&roleID, &permV)
		if err != nil {
			WriteError(w, http.StatusUnauthorized, "user no longer active")
			return
		}

		access, err := auth.IssueAccessToken(secret, userID, roleID, tenantID, permV, time.Now())
		if err != nil {
			WriteError(w, http.StatusInternalServerError, "refresh failed")
			return
		}
		newRefresh, newDigest, err := auth.NewRefreshToken()
		if err != nil {
			WriteError(w, http.StatusInternalServerError, "refresh failed")
			return
		}
		if _, err := tx.Exec(ctx,
			`UPDATE refresh_tokens SET rotated_at = now() WHERE tenant_id = $1 AND id = $2`,
			tenantID, tokenID); err != nil {
			WriteError(w, http.StatusInternalServerError, "refresh failed")
			return
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO refresh_tokens (tenant_id, id, user_id, token_digest, expires_at)
			VALUES ($1, $2, $3, $4, $5)`,
			tenantID, uuid.New(), userID, newDigest, time.Now().Add(refreshTokenTTL)); err != nil {
			WriteError(w, http.StatusInternalServerError, "refresh failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			WriteError(w, http.StatusInternalServerError, "refresh failed")
			return
		}

		WriteJSON(w, http.StatusOK, map[string]any{
			"accessToken":  access,
			"refreshToken": newRefresh,
		})
	}
}

func meHandler(pool *pgxpool.Pool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, _ := IdentityFromContext(r.Context())

		tx, err := tenancy.Begin(r.Context(), pool)
		if err != nil {
			WriteError(w, http.StatusInternalServerError, "profile load failed")
			return
		}
		defer tx.Rollback(r.Context())

		var name, phone string
		if err := tx.QueryRow(r.Context(),
			`SELECT name, phone FROM users WHERE tenant_id = current_tenant() AND id = $1`, id.UserID).Scan(&name, &phone); err != nil {
			WriteError(w, http.StatusInternalServerError, "profile load failed")
			return
		}
		branding, config, err := tenantcfg.Load(r.Context(), tx)
		if err != nil {
			WriteError(w, http.StatusInternalServerError, "profile load failed")
			return
		}
		// The crate tare rides along on /me because the stock-in screen has to
		// show the operator the same subtraction the server will perform
		// (gross − crates × tare). It lives in asset_type_config, which needs
		// TEN:read — a Supervisor has none — so without this the app would have
		// to guess, and a preview that disagrees with the server is worse than
		// no preview at all.
		var crateTare string
		if err := tx.QueryRow(r.Context(), `
			SELECT COALESCE((SELECT tare_weight_kg::text FROM asset_type_config
			                 WHERE tenant_id = current_tenant() AND asset_type = 'crate'), '0')`).Scan(&crateTare); err != nil {
			WriteError(w, http.StatusInternalServerError, "profile load failed")
			return
		}
		WriteJSON(w, http.StatusOK, map[string]any{
			"user": map[string]any{
				"id": id.UserID, "name": name, "phone": phone, "permissions": id.Permissions,
			},
			"branding":    branding,
			"config":      config,
			"crateTareKg": crateTare,
		})
	}
}
