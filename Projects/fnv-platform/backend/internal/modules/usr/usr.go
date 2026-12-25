// Package usr implements M16: the employee master (FR-USR-01), custom roles
// composed from granular permissions (FR-USR-03), immediate access
// revocation on deactivation or role change via perm_v bumping (FR-USR-05),
// and the audit log view (FR-USR-06). The four core roles remain immutable
// (FR-USR-02, enforced here and seeded at tenant creation).
package usr

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/auth"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

func Register(reg *httpapi.Registrar, d modules.Deps) {
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/users", Module: rbac.USR, Need: rbac.Read, Handler: listUsers(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/users", Module: rbac.USR, Need: rbac.Full, Handler: createUser(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPatch, Pattern: "/users/{userID}", Module: rbac.USR, Need: rbac.Full, Handler: patchUser(d)})
	// Setting a password after the user exists. Until this, one could only be
	// given at creation — so a forgotten password had no remedy at all and a
	// user created without one could never log in. See password.go.
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/users/{userID}/password", Module: rbac.USR, Need: rbac.Full, Handler: setPassword(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/roles", Module: rbac.USR, Need: rbac.Read, Handler: listRoles(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/roles", Module: rbac.USR, Need: rbac.Full, Handler: createRole(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPatch, Pattern: "/roles/{roleID}", Module: rbac.USR, Need: rbac.Full, Handler: patchRole(d)})
	reg.Handle(httpapi.Route{Method: http.MethodDelete, Pattern: "/roles/{roleID}", Module: rbac.USR, Need: rbac.Full, Handler: deleteRole(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/audit-log", Module: rbac.USR, Need: rbac.Full, Handler: auditLog(d)})
}

func listUsers(d modules.Deps) http.HandlerFunc {
	type user struct {
		ID       uuid.UUID `json:"id"`
		Name     string    `json:"name"`
		Phone    string    `json:"phone"`
		RoleID   uuid.UUID `json:"roleId"`
		RoleName string    `json:"roleName"`
		Status   string    `json:"status"`
		Details  string    `json:"details"`
		// Every role held, primary included (request #11). RoleID/RoleName
		// stay as the primary so existing screens are unchanged.
		Roles []roleRef `json:"roles"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "user list failed")
			return
		}
		defer tx.Rollback(r.Context())
		rows, err := tx.Query(r.Context(), `
			SELECT u.id, u.name, u.phone, u.role_id, r.name, u.status, u.details
			FROM users u
			JOIN roles r ON r.tenant_id = u.tenant_id AND r.id = u.role_id
			WHERE u.tenant_id = current_tenant()
			ORDER BY u.status, u.name`)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "user list failed")
			return
		}
		defer rows.Close()
		out := []user{}
		for rows.Next() {
			var u user
			if err := rows.Scan(&u.ID, &u.Name, &u.Phone, &u.RoleID, &u.RoleName, &u.Status, &u.Details); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "user list failed")
				return
			}
			out = append(out, u)
		}
		if err := rows.Err(); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "user list failed")
			return
		}
		byUser, err := userRoleNames(r.Context(), tx)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "user list failed")
			return
		}
		for i := range out {
			out[i].Roles = byUser[out[i].ID]
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"users": out})
	}
}

func createUser(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Name     string      `json:"name"`
			Phone    string      `json:"phone"`
			RoleID   uuid.UUID   `json:"roleId"`
			RoleIDs  []uuid.UUID `json:"roleIds"` // extra roles beyond the primary (request #11)
			Password string      `json:"password"`
			Details  string      `json:"details"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "name, phone, and roleId are required")
			return
		}
		// Trimmed here for the same reason as on the patch: a phone stored with
		// a stray space looks correct on every screen and matches nothing at
		// login. Pasted numbers carry them often.
		req.Name, req.Phone = strings.TrimSpace(req.Name), strings.TrimSpace(req.Phone)
		if req.Name == "" || req.Phone == "" || req.RoleID == uuid.Nil {
			httpapi.WriteError(w, http.StatusBadRequest, "name, phone, and roleId are required")
			return
		}
		var hash *string
		if req.Password != "" {
			h, err := auth.HashPassword(req.Password)
			if err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "user create failed")
				return
			}
			hash = &h
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "user create failed")
			return
		}
		defer tx.Rollback(ctx)

		id := uuid.New()
		tag, err := tx.Exec(ctx, `
			INSERT INTO users (tenant_id, id, name, phone, password_hash, role_id, details)
			VALUES (current_tenant(), $1, $2, $3, $4, $5, $6)
			ON CONFLICT (tenant_id, phone) DO NOTHING`,
			id, req.Name, req.Phone, hash, req.RoleID, req.Details)
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "user create failed; check the role")
			return
		}
		if tag.RowsAffected() == 0 {
			httpapi.WriteError(w, http.StatusConflict, "a user with this phone already exists")
			return
		}
		if err := setUserRoles(ctx, tx, id, req.RoleID, req.RoleIDs); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "user create failed; check the roles")
			return
		}
		if err := audit.Record(ctx, tx, caller.UserID, "user.created", "user", id.String(),
			nil, map[string]any{"name": req.Name, "roleId": req.RoleID, "roleIds": req.RoleIDs}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "user create failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "user create failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{"id": id})
	}
}

// patchUser handles name, phone, role and status changes. The
// permission-sensitive ones bump perm_v, which invalidates every outstanding
// access token for the user (the auth middleware matches perm_v); deactivation
// and a phone change additionally revoke refresh tokens so nothing can be
// renewed (FR-USR-05).
func patchUser(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		userID, err := uuid.Parse(chi.URLParam(r, "userID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid user id")
			return
		}
		var req struct {
			Name    *string     `json:"name"`
			Phone   *string     `json:"phone"`
			RoleID  *uuid.UUID  `json:"roleId"`
			RoleIDs []uuid.UUID `json:"roleIds"` // whole set when present; nil leaves it alone
			Status  *string     `json:"status"`
			Details *string     `json:"details"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid body")
			return
		}
		if req.Status != nil && *req.Status != "active" && *req.Status != "deactivated" {
			httpapi.WriteError(w, http.StatusBadRequest, "status must be active or deactivated")
			return
		}
		// Trimmed because the phone IS the login identity: a stray space saved
		// here is invisible on screen and would make every login attempt fail
		// against a number that looks exactly right.
		if req.Phone != nil {
			trimmed := strings.TrimSpace(*req.Phone)
			if trimmed == "" {
				httpapi.WriteError(w, http.StatusBadRequest, "phone cannot be empty")
				return
			}
			req.Phone = &trimmed
		}
		if req.Name != nil {
			trimmed := strings.TrimSpace(*req.Name)
			if trimmed == "" {
				httpapi.WriteError(w, http.StatusBadRequest, "name cannot be empty")
				return
			}
			req.Name = &trimmed
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())

		// Nobody switches off the account they are signed in as.
		//
		// This is not hypothetical: the preview tenant's only Admin did exactly
		// this on 2026-08-09 and locked itself out. Deactivation revokes the
		// user's refresh tokens and bumps perm_v, so the session ends
		// immediately and the login that would undo it is the login the change
		// just blocked. With one Admin on a tenant there is no route back
		// through the product at all — it took direct database access.
		//
		// Refused here rather than hidden in the UI: the button is one caller
		// of this endpoint, and a guard that lives in a screen protects only
		// the people who go through that screen.
		if req.Status != nil && *req.Status == "deactivated" && userID == caller.UserID {
			httpapi.WriteError(w, http.StatusConflict,
				"you cannot deactivate the account you are signed in as — ask another administrator to do it")
			return
		}

		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "user update failed")
			return
		}
		defer tx.Rollback(ctx)

		// Read the phone before touching it: whether it actually MOVED decides
		// whether to end their sessions. An edit form posts every field, so a
		// name correction would otherwise sign the person out for nothing.
		var oldPhone string
		phoneMoved := false
		if req.Phone != nil {
			if err := tx.QueryRow(ctx, `SELECT phone FROM users
				WHERE tenant_id = current_tenant() AND id = $1`, userID).Scan(&oldPhone); err != nil {
				httpapi.WriteError(w, http.StatusNotFound, "user not found")
				return
			}
			phoneMoved = oldPhone != *req.Phone
		}

		// A role-set change is as permission-sensitive as a role change: it must
		// invalidate the tokens already issued, or the new role stays unusable
		// (and a removed one stays usable) until they expire. A phone change
		// counts too — it is the login identity, so a number handed to somebody
		// else must not leave the previous holder signed in.
		permSensitive := req.RoleID != nil || req.Status != nil || req.RoleIDs != nil || phoneMoved
		tag, err := tx.Exec(ctx, `
			UPDATE users SET
				name = COALESCE($2, name),
				role_id = COALESCE($3, role_id),
				status = COALESCE($4, status),
				details = COALESCE($5, details),
				phone = COALESCE($7, phone),
				perm_v = perm_v + CASE WHEN $6 THEN 1 ELSE 0 END,
				updated_at = now()
			WHERE tenant_id = current_tenant() AND id = $1`,
			userID, req.Name, req.RoleID, req.Status, req.Details, permSensitive, req.Phone)
		if isUniqueViolation(err) {
			// Worth naming, because the row it collides with is often
			// deactivated and therefore easy to miss on the employee list.
			httpapi.WriteError(w, http.StatusConflict, "a user with this phone already exists")
			return
		}
		if err != nil || tag.RowsAffected() == 0 {
			httpapi.WriteError(w, http.StatusNotFound, "user not found (or invalid role)")
			return
		}
		// Re-derive the set whenever either half moved. A primary-role change
		// alone still has to run: the old primary must stop being implied and
		// the new one must be included.
		if req.RoleID != nil || req.RoleIDs != nil {
			var primary uuid.UUID
			if err := tx.QueryRow(ctx, `SELECT role_id FROM users
				WHERE tenant_id = current_tenant() AND id = $1`, userID).Scan(&primary); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "user update failed")
				return
			}
			extras := req.RoleIDs
			if extras == nil {
				// Only the primary moved — keep the extras they already hold.
				rows, err := tx.Query(ctx, `SELECT role_id FROM user_roles
					WHERE tenant_id = current_tenant() AND user_id = $1`, userID)
				if err != nil {
					httpapi.WriteError(w, http.StatusInternalServerError, "user update failed")
					return
				}
				for rows.Next() {
					var id uuid.UUID
					if err := rows.Scan(&id); err != nil {
						rows.Close()
						httpapi.WriteError(w, http.StatusInternalServerError, "user update failed")
						return
					}
					extras = append(extras, id)
				}
				rows.Close()
				if err := rows.Err(); err != nil {
					httpapi.WriteError(w, http.StatusInternalServerError, "user update failed")
					return
				}
			}
			if err := setUserRoles(ctx, tx, userID, primary, extras); err != nil {
				httpapi.WriteError(w, http.StatusBadRequest, "user update failed; check the roles")
				return
			}
		}
		// Bumping perm_v alone kills the short-lived access token; the refresh
		// token would quietly mint a new one. Both halves have to go whenever
		// the account is being taken away from whoever currently holds it.
		if (req.Status != nil && *req.Status == "deactivated") || phoneMoved {
			if _, err := tx.Exec(ctx, `
				DELETE FROM refresh_tokens WHERE tenant_id = current_tenant() AND user_id = $1`, userID); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "user update failed")
				return
			}
		}
		// A tenant must never be left without a way in.
		//
		// Checked as a POST-CONDITION, after the write and inside the same
		// transaction, rather than by predicting the request. Three different
		// edits strand a tenant identically — deactivating the last Admin,
		// moving their primary role off Admin, or posting a roleIds set that no
		// longer contains it — and an edit form submits all three fields at
		// once. Asking "is an Admin still standing?" answers all of them, and
		// keeps answering when a fourth route is added later.
		//
		// The self-deactivation guard above is the common case caught early
		// with a clearer message; this is the backstop that cannot be reasoned
		// around.
		var adminsLeft int
		if err := tx.QueryRow(ctx, `
			SELECT count(*) FROM users u
			WHERE u.tenant_id = current_tenant() AND u.status = 'active'
			  AND (
			    -- The role lives in TWO places and either one grants it: the
			    -- primary on the user row, and the role SET. Counting only the
			    -- set missed every user whose Admin role is primary and who has
			    -- no user_roles row at all — which made this refuse ordinary
			    -- edits like a phone change, because it read zero Admins.
			    EXISTS (SELECT 1 FROM roles r
			            WHERE r.tenant_id = u.tenant_id AND r.id = u.role_id AND r.name = $1)
			    OR EXISTS (SELECT 1 FROM user_roles ur
			               JOIN roles r2 ON r2.tenant_id = ur.tenant_id AND r2.id = ur.role_id
			               WHERE ur.tenant_id = u.tenant_id AND ur.user_id = u.id AND r2.name = $1)
			  )`,
			rbac.RoleAdmin).Scan(&adminsLeft); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "user update failed")
			return
		}
		if adminsLeft == 0 {
			// The rollback is the deferred tx.Rollback; returning here discards
			// the write entirely, so the tenant keeps the administrator it has.
			httpapi.WriteError(w, http.StatusConflict,
				"this is the last active administrator — give another user the Admin role first, "+
					"otherwise nobody could sign in to undo it")
			return
		}

		var before any
		after := map[string]any{"roleId": req.RoleID, "roleIds": req.RoleIDs, "status": req.Status}
		if phoneMoved {
			// The old number is the whole point of the record: it is how you
			// answer "who was signing in as this account last week?".
			before = map[string]any{"phone": oldPhone}
			after["phone"] = *req.Phone
		}
		if err := audit.Record(ctx, tx, caller.UserID, "user.updated", "user", userID.String(),
			before, after); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "user update failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "user update failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}

func isUniqueViolation(err error) bool {
	var pgErr interface{ SQLState() string }
	return errors.As(err, &pgErr) && pgErr.SQLState() == "23505"
}

func listRoles(d modules.Deps) http.HandlerFunc {
	type role struct {
		ID          uuid.UUID       `json:"id"`
		Name        string          `json:"name"`
		IsCore      bool            `json:"isCore"`
		Permissions json.RawMessage `json:"permissions"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "role list failed")
			return
		}
		defer tx.Rollback(r.Context())
		rows, err := tx.Query(r.Context(), `
			SELECT id, name, is_core, permissions FROM roles
			WHERE tenant_id = current_tenant() ORDER BY is_core DESC, name`)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "role list failed")
			return
		}
		defer rows.Close()
		out := []role{}
		for rows.Next() {
			var rl role
			if err := rows.Scan(&rl.ID, &rl.Name, &rl.IsCore, &rl.Permissions); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "role list failed")
				return
			}
			out = append(out, rl)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"roles": out})
	}
}

// createRole builds a custom role from granular permissions (FR-USR-03):
// module codes must be known, levels must parse, and core-role names are
// reserved (FR-USR-02).
func createRole(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Name        string           `json:"name"`
			Permissions rbac.Permissions `json:"permissions"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Name == "" || len(req.Permissions) == 0 {
			httpapi.WriteError(w, http.StatusBadRequest, "name and permissions are required (levels: none, read, write_own, write, full)")
			return
		}
		known := map[string]bool{}
		for _, m := range rbac.AllModules() {
			known[m] = true
		}
		for module := range req.Permissions {
			if !known[module] {
				httpapi.WriteError(w, http.StatusBadRequest, "unknown module "+module)
				return
			}
		}
		for _, core := range []string{rbac.RoleAdmin, rbac.RoleSupervisor, rbac.RolePacker, rbac.RoleDriver} {
			if req.Name == core {
				httpapi.WriteError(w, http.StatusConflict, "core role names are reserved and immutable")
				return
			}
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "role create failed")
			return
		}
		defer tx.Rollback(ctx)

		permsJSON, _ := json.Marshal(req.Permissions)
		id := uuid.New()
		tag, err := tx.Exec(ctx, `
			INSERT INTO roles (tenant_id, id, name, is_core, permissions)
			VALUES (current_tenant(), $1, $2, FALSE, $3)
			ON CONFLICT (tenant_id, name) DO NOTHING`, id, req.Name, permsJSON)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "role create failed")
			return
		}
		if tag.RowsAffected() == 0 {
			httpapi.WriteError(w, http.StatusConflict, "a role with this name already exists")
			return
		}
		if err := audit.Record(ctx, tx, caller.UserID, "role.created", "role", id.String(),
			nil, map[string]any{"name": req.Name, "permissions": req.Permissions}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "role create failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "role create failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{"id": id})
	}
}

func auditLog(d modules.Deps) http.HandlerFunc {
	type entry struct {
		ID       uuid.UUID       `json:"id"`
		UserName *string         `json:"userName"`
		Action   string          `json:"action"`
		Entity   string          `json:"entity"`
		EntityID string          `json:"entityId"`
		Before   json.RawMessage `json:"before"`
		After    json.RawMessage `json:"after"`
		Ts       time.Time       `json:"ts"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "audit load failed")
			return
		}
		defer tx.Rollback(r.Context())
		rows, err := tx.Query(r.Context(), `
			SELECT a.id, u.name, a.action, a.entity, a.entity_id, a.before, a.after, a.ts
			FROM audit_log a
			LEFT JOIN users u ON u.tenant_id = a.tenant_id AND u.id = a.user_id
			WHERE a.tenant_id = current_tenant()
			  AND ($1 = '' OR a.entity = $1)
			ORDER BY a.ts DESC LIMIT 200`, r.URL.Query().Get("entity"))
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "audit load failed")
			return
		}
		defer rows.Close()
		out := []entry{}
		for rows.Next() {
			var e entry
			if err := rows.Scan(&e.ID, &e.UserName, &e.Action, &e.Entity, &e.EntityID, &e.Before, &e.After, &e.Ts); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "audit load failed")
				return
			}
			out = append(out, e)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"entries": out})
	}
}

// roleGuard loads a role for mutation and refuses the four core roles. Their
// permission sets are the SRS Section 4.2 matrix that the permission sweep
// asserts against (FR-USR-02) — editing one would silently invalidate that
// contract for every tenant.
func roleGuard(r *http.Request, tx pgx.Tx) (uuid.UUID, string, rbac.Permissions, int, string) {
	roleID, err := uuid.Parse(chi.URLParam(r, "roleID"))
	if err != nil {
		return uuid.Nil, "", nil, http.StatusBadRequest, "invalid role id"
	}
	var name string
	var isCore bool
	var permsJSON []byte
	if err := tx.QueryRow(r.Context(), `
		SELECT name, is_core, permissions FROM roles
		WHERE tenant_id = current_tenant() AND id = $1 FOR UPDATE`, roleID).Scan(&name, &isCore, &permsJSON); err != nil {
		return uuid.Nil, "", nil, http.StatusNotFound, "role not found"
	}
	if isCore {
		return uuid.Nil, "", nil, http.StatusConflict, "the built-in roles cannot be changed; copy one into a new role instead"
	}
	var perms rbac.Permissions
	_ = json.Unmarshal(permsJSON, &perms)
	return roleID, name, perms, 0, ""
}

// patchRole edits a custom role's name and/or permissions. Enforcement is
// live — AuthMiddleware re-reads r.permissions on every request — so a saved
// change binds on the holder's next API call without a re-login.
func patchRole(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Name        string           `json:"name"`
			Permissions rbac.Permissions `json:"permissions"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid role")
			return
		}
		if req.Name == "" && len(req.Permissions) == 0 {
			httpapi.WriteError(w, http.StatusBadRequest, "nothing to update")
			return
		}
		known := map[string]bool{}
		for _, m := range rbac.AllModules() {
			known[m] = true
		}
		for module := range req.Permissions {
			if !known[module] {
				httpapi.WriteError(w, http.StatusBadRequest, "unknown module "+module)
				return
			}
		}
		for _, core := range []string{rbac.RoleAdmin, rbac.RoleSupervisor, rbac.RolePacker, rbac.RoleDriver} {
			if req.Name == core {
				httpapi.WriteError(w, http.StatusConflict, "core role names are reserved and immutable")
				return
			}
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "role update failed")
			return
		}
		defer tx.Rollback(ctx)

		roleID, oldName, oldPerms, code, msg := roleGuard(r, tx)
		if code != 0 {
			httpapi.WriteError(w, code, msg)
			return
		}

		name := oldName
		if req.Name != "" {
			name = req.Name
		}
		perms := oldPerms
		if len(req.Permissions) > 0 {
			perms = req.Permissions
		}
		permsJSON, _ := json.Marshal(perms)
		if _, err := tx.Exec(ctx, `
			UPDATE roles SET name = $2, permissions = $3, updated_at = now()
			WHERE tenant_id = current_tenant() AND id = $1`, roleID, name, permsJSON); err != nil {
			httpapi.WriteError(w, http.StatusConflict, "a role with this name already exists")
			return
		}
		if err := audit.Record(ctx, tx, caller.UserID, "role.updated", "role", roleID.String(),
			map[string]any{"name": oldName, "permissions": oldPerms},
			map[string]any{"name": name, "permissions": perms}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "role update failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "role update failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}

// deleteRole removes a custom role. A role still assigned to someone is
// refused by name and headcount: users.role_id is NOT NULL, so deleting it
// would either orphan the row or strand those people with no permissions.
func deleteRole(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "role delete failed")
			return
		}
		defer tx.Rollback(ctx)

		roleID, name, perms, code, msg := roleGuard(r, tx)
		if code != 0 {
			httpapi.WriteError(w, code, msg)
			return
		}

		// Counted across user_roles, not users.role_id: since request #11 a role
		// can be held as somebody's second role, and deleting it would either
		// fail on the foreign key (a 500) or quietly strip a permission.
		var holders int
		if err := tx.QueryRow(ctx, `
			SELECT COUNT(DISTINCT user_id) FROM user_roles
			WHERE tenant_id = current_tenant() AND role_id = $1`, roleID).Scan(&holders); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "role delete failed")
			return
		}
		if holders > 0 {
			httpapi.WriteError(w, http.StatusConflict,
				strconv.Itoa(holders)+" user(s) still have the "+name+" role; move them to another role first")
			return
		}
		if _, err := tx.Exec(ctx, `
			DELETE FROM roles WHERE tenant_id = current_tenant() AND id = $1`, roleID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "role delete failed")
			return
		}
		if err := audit.Record(ctx, tx, caller.UserID, "role.deleted", "role", roleID.String(),
			map[string]any{"name": name, "permissions": perms}, nil); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "role delete failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "role delete failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}
