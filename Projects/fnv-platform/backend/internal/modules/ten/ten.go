// Package ten implements M17: per-tenant branding (FR-TEN-02) and the
// operational configuration knobs (FR-TEN-04). Branding and config are stored
// as JSONB on the tenants row and read back by the shell (/me), the invoice
// PDF, label printing, grading/wastage, RTV, and purchase gross-up — this
// module is the write path plus a canonical read that fills defaults.
package ten

import (
	"encoding/json"
	"net/http"
	"strings"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenantcfg"
)

func Register(reg *httpapi.Registrar, d modules.Deps) {
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/tenant/branding", Module: rbac.TEN, Need: rbac.Read, Handler: getBranding(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPut, Pattern: "/tenant/branding", Module: rbac.TEN, Need: rbac.Full, Handler: putBranding(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/tenant/config", Module: rbac.TEN, Need: rbac.Read, Handler: getConfig(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPut, Pattern: "/tenant/config", Module: rbac.TEN, Need: rbac.Full, Handler: putConfig(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/tenant/usage", Module: rbac.TEN, Need: rbac.Read, Handler: getUsage(d)})
}

func getBranding(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "branding load failed")
			return
		}
		defer tx.Rollback(r.Context())
		branding, _, err := tenantcfg.Load(r.Context(), tx)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "branding load failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"branding": branding})
	}
}

func putBranding(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var branding tenantcfg.Branding
		if err := json.NewDecoder(r.Body).Decode(&branding); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid branding body")
			return
		}
		if strings.TrimSpace(branding.BusinessName) == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "business_name is required")
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "branding save failed")
			return
		}
		defer tx.Rollback(ctx)

		if err := tenantcfg.SaveBranding(ctx, tx, branding); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "branding save failed")
			return
		}
		if err := audit.Record(ctx, tx, caller.UserID, "tenant.branding_updated", "tenant", caller.UserID.String(),
			nil, map[string]any{"business_name": branding.BusinessName}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "branding save failed")
			return
		}
		// Re-load so the response carries the canonical, default-filled view.
		saved, _, err := tenantcfg.Load(ctx, tx)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "branding save failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "branding save failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"branding": saved})
	}
}

func getConfig(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "config load failed")
			return
		}
		defer tx.Rollback(r.Context())
		_, config, err := tenantcfg.Load(r.Context(), tx)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "config load failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"config": config})
	}
}

func putConfig(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var config tenantcfg.Config
		if err := json.NewDecoder(r.Body).Decode(&config); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid config body")
			return
		}
		// purchase_formula must stay within the known set; anything else falls
		// back to the safe additive default (do NOT silently change calc).
		if config.PurchaseFormula != "" && config.PurchaseFormula != "additive" && config.PurchaseFormula != "yield" {
			httpapi.WriteError(w, http.StatusBadRequest, "purchase_formula must be 'additive' or 'yield'")
			return
		}
		if config.WastageWindowDays != 0 && (config.WastageWindowDays < 7 || config.WastageWindowDays > 90) {
			httpapi.WriteError(w, http.StatusBadRequest, "wastage_window_days must be between 7 and 90")
			return
		}
		if config.RTVWindowDays != 0 && config.RTVWindowDays < 1 {
			httpapi.WriteError(w, http.StatusBadRequest, "rtv_window_days must be positive")
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "config save failed")
			return
		}
		defer tx.Rollback(ctx)

		if err := tenantcfg.SaveConfig(ctx, tx, config); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "config save failed")
			return
		}
		if err := audit.Record(ctx, tx, caller.UserID, "tenant.config_updated", "tenant", caller.UserID.String(),
			nil, map[string]any{"purchase_formula": config.PurchaseFormula}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "config save failed")
			return
		}
		saved := func() tenantcfg.Config {
			_, c, _ := tenantcfg.Load(ctx, tx)
			return c
		}()
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "config save failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"config": saved})
	}
}

// getUsage is the per-tenant usage report (FR-TEN-07/08): headcount, the count
// of operational documents raised today, and total media storage. "Documents"
// sums the day's indents, invoices, dispatches, and stock-ins — the records a
// distributor actually produces in a day; storage is the exact byte sum of the
// tenant's uploaded media. Every figure is scoped to current_tenant(), so the
// report is per-tenant by construction. (The day boundary is server-local; the
// documents grain is open to client refinement, Q-adjacent.)
func getUsage(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "usage load failed")
			return
		}
		defer tx.Rollback(ctx)

		var users, documentsToday, files, storageBytes int64
		if err := tx.QueryRow(ctx,
			`SELECT COUNT(*) FROM users WHERE tenant_id = current_tenant()`).Scan(&users); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "usage load failed")
			return
		}
		if err := tx.QueryRow(ctx, `
			SELECT
				(SELECT COUNT(*) FROM indents    WHERE tenant_id = current_tenant() AND created_at::date = current_date) +
				(SELECT COUNT(*) FROM invoices   WHERE tenant_id = current_tenant() AND created_at::date = current_date) +
				(SELECT COUNT(*) FROM dispatches WHERE tenant_id = current_tenant() AND created_at::date = current_date) +
				(SELECT COUNT(*) FROM stock_ins  WHERE tenant_id = current_tenant() AND created_at::date = current_date)`).Scan(&documentsToday); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "usage load failed")
			return
		}
		if err := tx.QueryRow(ctx, `
			SELECT COUNT(*), COALESCE(SUM(size_bytes), 0)
			FROM media_assets WHERE tenant_id = current_tenant()`).Scan(&files, &storageBytes); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "usage load failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"users":          users,
			"documentsToday": documentsToday,
			"storageFiles":   files,
			"storageBytes":   storageBytes,
		})
	}
}
