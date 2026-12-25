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
func (d *Deps) handleAdminSetUserPlan(w http.ResponseWriter, r *http.Request) {
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	var body struct {
		Plan string `json:"plan"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if body.Plan != "free" && body.Plan != "premium" {
		writeErr(w, http.StatusBadRequest, "invalid_request", "plan must be free or premium")
		return
	}
	if err := d.St.Q.SetUserPlanByID(r.Context(), db.SetUserPlanByIDParams{ID: id, Plan: body.Plan}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not change plan")
		return
	}
	d.Log.Info("admin set user plan", "user", id, "plan", body.Plan)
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
