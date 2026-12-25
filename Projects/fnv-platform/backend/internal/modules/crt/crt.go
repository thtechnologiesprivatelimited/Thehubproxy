// Package crt implements the B3 slice of M8: vendor-side crate balances and
// returns (FR-CRT-01/03/05) and the per-tenant tare configuration
// (FR-CRT-10). The channel-side ledger activates with dispatch (B5) and the
// full dashboard with it.
package crt

import (
	"encoding/json"
	"errors"
	"net/http"

	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/ledger"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

func Register(reg *httpapi.Registrar, d modules.Deps) {
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/crates/balances", Module: rbac.CRT, Need: rbac.Read, Handler: balances(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/crates/movements", Module: rbac.CRT, Need: rbac.Read, Handler: listMovements(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/crates/vendor-returns", Module: rbac.CRT, Need: rbac.Write, Handler: vendorReturn(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/crates/store-returns", Module: rbac.CRT, Need: rbac.Write, Handler: storeReturn(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPut, Pattern: "/crates/tare", Module: rbac.CRT, Need: rbac.Full, Handler: setTare(d)})
	// Admin-only: damaged/lost/found adjustments (FR-CRT-09) and go-live opening
	// balances (FR-CRT-07). Need Full → a Supervisor/Driver (CRT=Write) is blocked.
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/crates/adjustments", Module: rbac.CRT, Need: rbac.Full, Handler: adjustCrate(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/crates/opening-balances", Module: rbac.CRT, Need: rbac.Full, Handler: openingBalances(d)})
}

// storeReturn records containers coming back from a marketplace store,
// typically captured by the Driver at receiving time (FR-CRT-04); the ledger
// rejects returns beyond the outstanding balance (FR-CRT-05).
func storeReturn(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			StoreID   uuid.UUID `json:"storeId"`
			AssetType string    `json:"assetType"`
			Count     int       `json:"count"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.StoreID == uuid.Nil || req.Count <= 0 {
			httpapi.WriteError(w, http.StatusBadRequest, "storeId and a positive count are required")
			return
		}
		if req.AssetType != "crate" && req.AssetType != "insulated_box" {
			httpapi.WriteError(w, http.StatusBadRequest, "assetType must be crate or insulated_box")
			return
		}
		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "return failed")
			return
		}
		defer tx.Rollback(ctx)

		err = ledger.Post(ctx, tx, ledger.Posting{
			Account: ledger.Account{Kind: ledger.CrateStore, Key: req.StoreID.String() + "/" + req.AssetType},
			Delta:   dec.FromInt(int64(req.Count)).Neg(),
			RefType: "store_return", RefID: uuid.NewString(), CreatedBy: caller.UserID,
		})
		var neg ledger.ErrNegativeBalance
		if errors.As(err, &neg) {
			httpapi.WriteError(w, http.StatusConflict,
				"return exceeds the store's outstanding "+req.AssetType+" balance of "+neg.Current.String())
			return
		}
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "return failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "return failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{"ok": true})
	}
}

// balances is the crate dashboard (FR-CRT-06): crates owed to vendors and,
// per store and asset type, the outstanding channel-side balance with the
// totals physically returned and adjusted (kept apart via ref_type) and the
// FIFO ageing of the oldest still-outstanding container.
func balances(d modules.Deps) http.HandlerFunc {
	type vendorRow struct {
		VendorID uuid.UUID `json:"vendorId"`
		Name     string    `json:"name"`
		Crates   string    `json:"crates"`
		AgeDays  int       `json:"ageDays"`
	}
	type storeRow struct {
		StoreID     uuid.UUID `json:"storeId"`
		StoreName   string    `json:"storeName"`
		Channel     string    `json:"channel"`
		AssetType   string    `json:"assetType"`
		Outstanding string    `json:"outstanding"`
		Returned    string    `json:"returned"`
		Adjusted    string    `json:"adjusted"`
		AgeDays     int       `json:"ageDays"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "balances failed")
			return
		}
		defer tx.Rollback(ctx)

		vendorAge, err := agingByKey(ctx, tx, ledger.CrateVendor)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "balances failed")
			return
		}
		storeAge, err := agingByKey(ctx, tx, ledger.CrateStore)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "balances failed")
			return
		}

		vRows, err := tx.Query(ctx, `
			SELECT v.id, v.name, trim_scale(a.cached_balance)::text, a.key
			FROM ledger_accounts a
			JOIN vendors v ON v.tenant_id = a.tenant_id AND v.id::text = split_part(a.key, '/', 1)
			WHERE a.tenant_id = current_tenant() AND a.kind = 'crate_vendor' AND a.cached_balance <> 0
			ORDER BY v.name`)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "balances failed")
			return
		}
		vendorSide := []vendorRow{}
		for vRows.Next() {
			var b vendorRow
			var key string
			if err := vRows.Scan(&b.VendorID, &b.Name, &b.Crates, &key); err != nil {
				vRows.Close()
				httpapi.WriteError(w, http.StatusInternalServerError, "balances failed")
				return
			}
			b.AgeDays = vendorAge[key]
			vendorSide = append(vendorSide, b)
		}
		vRows.Close()

		sRows, err := tx.Query(ctx, `
			SELECT s.id, s.name, c.code, split_part(a.key, '/', 2), a.key,
			       trim_scale(a.cached_balance)::text,
			       trim_scale(COALESCE(-agg.returned, 0))::text,
			       trim_scale(COALESCE(-agg.adjusted, 0))::text
			FROM ledger_accounts a
			JOIN stores s ON s.tenant_id = a.tenant_id AND s.id::text = split_part(a.key, '/', 1)
			JOIN channels c ON c.tenant_id = s.tenant_id AND c.id = s.channel_id
			LEFT JOIN (
				SELECT key,
				       SUM(delta) FILTER (WHERE ref_type = 'store_return') AS returned,
				       SUM(delta) FILTER (WHERE ref_type = 'crate_adjustment') AS adjusted
				FROM ledger_entries
				WHERE tenant_id = current_tenant() AND kind = 'crate_store'
				GROUP BY key
			) agg ON agg.key = a.key
			WHERE a.tenant_id = current_tenant() AND a.kind = 'crate_store' AND a.cached_balance <> 0
			ORDER BY s.name, split_part(a.key, '/', 2)`)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "balances failed")
			return
		}
		storeSide := []storeRow{}
		for sRows.Next() {
			var b storeRow
			var key string
			if err := sRows.Scan(&b.StoreID, &b.StoreName, &b.Channel, &b.AssetType, &key,
				&b.Outstanding, &b.Returned, &b.Adjusted); err != nil {
				sRows.Close()
				httpapi.WriteError(w, http.StatusInternalServerError, "balances failed")
				return
			}
			b.AgeDays = storeAge[key]
			storeSide = append(storeSide, b)
		}
		sRows.Close()

		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"vendorSide": vendorSide, "storeSide": storeSide})
	}
}

// vendorReturn records crates given back to a vendor; a return that would
// drive the balance negative is rejected with the current balance in the
// error (FR-CRT-05 via the ledger's negative-balance policy).
func vendorReturn(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			VendorID uuid.UUID `json:"vendorId"`
			Count    int       `json:"count"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.VendorID == uuid.Nil || req.Count <= 0 {
			httpapi.WriteError(w, http.StatusBadRequest, "vendorId and a positive count are required")
			return
		}
		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "return failed")
			return
		}
		defer tx.Rollback(ctx)

		err = ledger.Post(ctx, tx, ledger.Posting{
			Account: ledger.Account{Kind: ledger.CrateVendor, Key: req.VendorID.String() + "/crate"},
			Delta:   dec.FromInt(int64(req.Count)).Neg(),
			RefType: "crate_return", RefID: uuid.NewString(), CreatedBy: caller.UserID,
		})
		var neg ledger.ErrNegativeBalance
		if errors.As(err, &neg) {
			httpapi.WriteError(w, http.StatusConflict,
				"return of "+jsonInt(req.Count)+" exceeds the vendor's crate balance of "+neg.Current.String())
			return
		}
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "return failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "return failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{"ok": true})
	}
}

// setTare configures the per-tenant tare weight (FR-CRT-10); audit-logged,
// applies only to later stock-ins.
func setTare(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			AssetType    string `json:"assetType"`
			TareWeightKg string `json:"tareWeightKg"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid body")
			return
		}
		if req.AssetType != "crate" && req.AssetType != "insulated_box" {
			httpapi.WriteError(w, http.StatusBadRequest, "assetType must be crate or insulated_box")
			return
		}
		tare, err := dec.New(req.TareWeightKg)
		if err != nil || tare.IsNegative() {
			httpapi.WriteError(w, http.StatusBadRequest, "tareWeightKg must be a non-negative number")
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "tare update failed")
			return
		}
		defer tx.Rollback(ctx)

		var old *string
		_ = tx.QueryRow(ctx, `
			SELECT trim_scale(tare_weight_kg)::text FROM asset_type_config
			WHERE tenant_id = current_tenant() AND asset_type = $1`, req.AssetType).Scan(&old)
		if _, err := tx.Exec(ctx, `
			INSERT INTO asset_type_config (tenant_id, asset_type, tare_weight_kg)
			VALUES (current_tenant(), $1, $2)
			ON CONFLICT (tenant_id, asset_type) DO UPDATE SET tare_weight_kg = $2, updated_at = now()`,
			req.AssetType, tare); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "tare update failed")
			return
		}
		if err := audit.Record(ctx, tx, caller.UserID, "crate.tare_updated", "asset_type_config", req.AssetType,
			map[string]any{"tareKg": old}, map[string]any{"tareKg": tare.String()}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "tare update failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "tare update failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}

func jsonInt(n int) string {
	b, _ := json.Marshal(n)
	return string(b)
}
