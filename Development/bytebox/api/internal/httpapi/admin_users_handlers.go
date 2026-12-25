package httpapi

import (
	"net/http"
	"strings"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// Admin user management (/v1/admin/users/*), gated by the internal token. The
// existing GET /admin/users stays as the notification picker; these add a full
// paginated/filterable list + per-user detail and controls.

// narg returns a *string for an optional filter, nil when blank.
func narg(s string) *string {
	s = strings.TrimSpace(s)
	if s == "" {
		return nil
	}
	return &s
}

// handleAdminListUsers lists users across all statuses with optional q/status/
// plan filters and limit/offset paging, plus a total for the pager.
func (d *Deps) handleAdminListUsers(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	q := r.URL.Query()
	limit := queryInt(r, "limit", 25)
	if limit <= 0 || limit > 100 {
		limit = 25
	}
	offset := queryInt(r, "offset", 0)
	if offset < 0 {
		offset = 0
	}
	status := narg(q.Get("status"))
	plan := narg(q.Get("plan"))
	search := narg(q.Get("q"))

	rows, err := d.St.Q.ListUsersAdmin(ctx, db.ListUsersAdminParams{
		Status: status, Plan: plan, Q: search, Lim: limit, Off: offset,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not list users")
		return
	}
	total, _ := d.St.Q.CountUsersAdmin(ctx, db.CountUsersAdminParams{Status: status, Plan: plan, Q: search})

	out := make([]map[string]any, 0, len(rows))
	for _, u := range rows {
		out = append(out, map[string]any{
			"id":             u.ID,
			"display_name":   u.DisplayName,
			"email":          u.Email,
			"phone":          u.Phone,
			"username":       u.Username,
			"plan":           u.Plan,
			"status":         u.Status,
			"used_bytes":     u.UsedBytes,
			"last_active_at": u.LastActiveAt,
			"created_at":     u.CreatedAt,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"users": out, "total": total})
}

// handleAdminGetUser returns one user's full detail + lightweight stats.
func (d *Deps) handleAdminGetUser(w http.ResponseWriter, r *http.Request) {
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	u, err := d.St.Q.GetUserByID(r.Context(), id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "user not found")
		return
	}
	stats, _ := d.St.Q.AdminUserStats(r.Context(), id)
	writeJSON(w, http.StatusOK, map[string]any{
		"id":             u.ID,
		"display_name":   u.DisplayName,
		"email":          u.Email,
		"phone":          u.Phone,
		"username":       u.Username,
		"plan":           u.Plan,
		"status":         u.Status,
		"used_bytes":     u.UsedBytes,
		"quota_bytes":    u.QuotaBytes,
		"created_at":     u.CreatedAt,
		"last_active_at": u.LastActiveAt,
		"email_verified": u.EmailVerified,
		"phone_verified": u.PhoneVerified,
		"file_count":     stats.FileCount,
		"share_count":    stats.ShareCount,
	})
}

// handleAdminSetUserPlan changes a user's plan; the quota follows the plan.
//
// A premium grant also writes a provider='admin' subscriptions row. Without
// the row the comp exists only in users.plan, and the hourly sweeper — which
// derives plan from the ledger — silently reverts any comped user who ever
// held a store subscription. With it, comps survive the sweeper and
// recomputePlan like any other live subscription. `days` bounds the comp
// (default 3650 ≈ permanent-until-revoked); setting plan=free expires it.
func (d *Deps) handleAdminSetUserPlan(w http.ResponseWriter, r *http.Request) {
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	var body struct {
		Plan string `json:"plan"`
		Days int    `json:"days"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if body.Plan != "free" && body.Plan != "premium" {
		writeErr(w, http.StatusBadRequest, "invalid_request", "plan must be free or premium")
		return
	}
	ctx := r.Context()
	if body.Plan == "premium" {
		days := body.Days
		if days <= 0 {
			days = 3650
		}
		// external_id is stable per user so re-granting extends the same row
		// (and the (provider, external_id) unique index makes this an upsert).
		// Casts are load-bearing: $2::int because pgx binds Go ints as int8 and
		// make_interval(days => int8) does not exist, and $1::uuid because
		// using the same parameter as both a uuid and a text (for external_id)
		// makes Postgres refuse to deduce its type (SQLSTATE 42P08). Both
		// 500'd a live grant before being pinned down.
		if _, err := d.St.Pool.Exec(ctx, `
			INSERT INTO subscriptions (user_id, plan_id, provider, external_id, status, current_period_end)
			VALUES ($1::uuid, 'premium', 'admin', 'admin:' || $1::uuid::text, 'active', now() + make_interval(days => $2::int))
			ON CONFLICT (provider, external_id) DO UPDATE
			    SET status = 'active',
			        current_period_end = now() + make_interval(days => $2::int),
			        updated_at = now()`, id, days); err != nil {
			d.Log.Error("admin comp: subscription upsert failed", "user", id, "err", err)
			writeErr(w, http.StatusInternalServerError, "db_error", "could not record the comp")
			return
		}
	} else {
		// Revoking: end the comp row too, or the next webhook/sync recompute
		// would flip the user straight back to premium.
		if _, err := d.St.Pool.Exec(ctx, `
			UPDATE subscriptions SET status = 'expired', current_period_end = now(), updated_at = now()
			 WHERE user_id = $1 AND provider = 'admin' AND status = 'active'`, id); err != nil {
			writeErr(w, http.StatusInternalServerError, "db_error", "could not end the comp")
			return
		}
	}
	if err := d.St.Q.SetUserPlanByID(ctx, db.SetUserPlanByIDParams{ID: id, Plan: body.Plan}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not change plan")
		return
	}
	d.Log.Info("admin set user plan", "user", id, "plan", body.Plan, "days", body.Days)
	w.WriteHeader(http.StatusNoContent)
}

// handleAdminSetUserStatus suspends or reactivates a user. Suspending also revokes
// their refresh tokens, so combined with the login status gate they lose access
// within the access-token TTL. Deletion is a separate endpoint.
func (d *Deps) handleAdminSetUserStatus(w http.ResponseWriter, r *http.Request) {
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	var body struct {
		Status string `json:"status"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if body.Status != "active" && body.Status != "suspended" {
		writeErr(w, http.StatusBadRequest, "invalid_request", "status must be active or suspended")
		return
	}
	if err := d.St.Q.SetUserStatus(r.Context(), db.SetUserStatusParams{ID: id, Status: body.Status}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not update status")
		return
	}
	if body.Status == "suspended" {
		_ = d.St.Q.RevokeAllUserRefreshTokens(r.Context(), id)
	}
	d.Log.Info("admin set user status", "user", id, "status", body.Status)
	w.WriteHeader(http.StatusNoContent)
}

// handleAdminDeleteUser deletes a user account (admin-initiated), reusing the same
// purge path as self-delete: recycle files, revoke sessions, anonymize the row.
func (d *Deps) handleAdminDeleteUser(w http.ResponseWriter, r *http.Request) {
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	u, err := d.St.Q.GetUserByID(r.Context(), id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "user not found")
		return
	}
	if u.Status == "deleted" {
		w.WriteHeader(http.StatusNoContent) // already gone — idempotent
		return
	}
	if err := d.purgeUserAccount(r.Context(), id); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not delete user")
		return
	}
	d.Log.Info("admin deleted user", "user", id)
	w.WriteHeader(http.StatusNoContent)
}
