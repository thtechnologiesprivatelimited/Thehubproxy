// Package chn implements M2: the channel master with its preconfigured
// marketplaces (FR-CHN-02), store branches (FR-CHN-03), and the versioned
// import-format configuration the adapters consume (FR-CHN-05).
package chn

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/adapters"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

type Channel struct {
	ID                  uuid.UUID `json:"id"`
	Name                string    `json:"name"`
	Code                string    `json:"code"`
	IDScheme            string    `json:"idScheme"`
	AdapterKey          string    `json:"adapterKey"`
	ActiveFormatVersion *int      `json:"activeFormatVersion"`
	Status              string    `json:"status"`
}

type Store struct {
	ID          uuid.UUID `json:"id"`
	ChannelID   uuid.UUID `json:"channelId"`
	StoreCode   string    `json:"storeCode"`
	Name        string    `json:"name"`
	City        string    `json:"city"`
	Address     string    `json:"address"`
	AutoCreated bool      `json:"autoCreated"`
	Status      string    `json:"status"`
}

// Seed inserts the four preconfigured marketplaces (FR-CHN-02) for a new
// tenant. Called by platformctl inside the tenant-creation transaction.
func Seed(ctx context.Context, tx pgx.Tx, tenantID uuid.UUID) error {
	seeds := []struct {
		name, code, scheme string
	}{
		{"Blinkit", "BLINKIT", "own"},
		{"Flipkart", "FLIPKART", "ean"},
		{"Zepto", "ZEPTO", "own"},
		{"Swiggy Instamart", "INSTAMART", "own"},
	}
	for _, s := range seeds {
		if _, err := tx.Exec(ctx, `
			INSERT INTO channels (tenant_id, id, name, code, id_scheme, adapter_key)
			VALUES ($1, $2, $3, $4, $5, $6)`,
			tenantID, uuid.New(), s.name, s.code, s.scheme, adapters.KeyGenericXLSX); err != nil {
			return err
		}
	}
	return nil
}

func Register(reg *httpapi.Registrar, d modules.Deps) {
	reg.Handle(httpapi.Route{
		Method: http.MethodGet, Pattern: "/channels", Module: rbac.CHN, Need: rbac.Read,
		Handler: listChannels(d),
	})
	reg.Handle(httpapi.Route{
		Method: http.MethodPost, Pattern: "/channels", Module: rbac.CHN, Need: rbac.Write,
		Handler: createChannel(d),
	})
	reg.Handle(httpapi.Route{
		Method: http.MethodPatch, Pattern: "/channels/{channelID}", Module: rbac.CHN, Need: rbac.Write,
		Handler: patchChannel(d),
	})
	reg.Handle(httpapi.Route{
		Method: http.MethodGet, Pattern: "/channels/{channelID}/stores", Module: rbac.CHN, Need: rbac.Read,
		Handler: listStores(d),
	})
	reg.Handle(httpapi.Route{
		Method: http.MethodPost, Pattern: "/channels/{channelID}/stores", Module: rbac.CHN, Need: rbac.Write,
		Handler: createStore(d),
	})
	reg.Handle(httpapi.Route{
		Method: http.MethodPatch, Pattern: "/channels/{channelID}/stores/{storeID}", Module: rbac.CHN, Need: rbac.Write,
		Handler: patchStore(d),
	})
	reg.Handle(httpapi.Route{
		Method: http.MethodDelete, Pattern: "/channels/{channelID}/stores/{storeID}", Module: rbac.CHN, Need: rbac.Write,
		Handler: deleteStore(d),
	})
	reg.Handle(httpapi.Route{
		Method: http.MethodDelete, Pattern: "/channels/{channelID}", Module: rbac.CHN, Need: rbac.Write,
		Handler: deleteChannel(d),
	})
	reg.Handle(httpapi.Route{
		Method: http.MethodGet, Pattern: "/channels/{channelID}/store-report", Module: rbac.CHN, Need: rbac.Read,
		Handler: storeReport(d),
	})
	reg.Handle(httpapi.Route{
		Method: http.MethodGet, Pattern: "/channels/{channelID}/articles", Module: rbac.CHN, Need: rbac.Read,
		Handler: listArticles(d),
	})
	reg.Handle(httpapi.Route{
		Method: http.MethodPut, Pattern: "/channels/{channelID}/import-format", Module: rbac.CHN, Need: rbac.Write,
		Handler: putImportFormat(d),
	})
	reg.Handle(httpapi.Route{
		Method: http.MethodGet, Pattern: "/channels/{channelID}/import-format/history", Module: rbac.CHN, Need: rbac.Read,
		Handler: formatHistory(d),
	})
	reg.Handle(httpapi.Route{
		Method: http.MethodPost, Pattern: "/channels/{channelID}/import-format/preview", Module: rbac.CHN, Need: rbac.Write,
		Handler: previewImportFormat(d),
	})
}

// previewImportFormat dry-runs a candidate format against a sample workbook:
// nothing is stored, no indent is created, no store is auto-created. It is the
// difference between onboarding a channel by trial-and-error against live
// imports and seeing up front which headers resolved, which columns would
// become stores, and what the first rows actually parse to.
func previewImportFormat(d modules.Deps) http.HandlerFunc {
	const sampleRows = 12
	return func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseMultipartForm(16 << 20); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "expected a multipart upload")
			return
		}
		var cfg adapters.FormatConfig
		if err := json.Unmarshal([]byte(r.FormValue("config")), &cfg); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "config must be a JSON format configuration")
			return
		}
		file, _, err := r.FormFile("file")
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "file field is missing")
			return
		}
		defer file.Close()
		sample, err := io.ReadAll(file)
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "could not read the uploaded file")
			return
		}

		// Structural problems are the useful answer here, not an error status:
		// the whole point is to show the operator what is wrong so they can fix
		// the config. Only the shape of the workbook itself is fatal.
		out := map[string]any{}
		preview, describeErr := adapters.DescribeXLSX(bytes.NewReader(sample), cfg)
		out["preview"] = preview
		if describeErr != nil {
			var se adapters.StructuralError
			if errors.As(describeErr, &se) {
				out["error"] = se.Reason
				httpapi.WriteJSON(w, http.StatusOK, out)
				return
			}
			httpapi.WriteError(w, http.StatusInternalServerError, "preview failed")
			return
		}

		adapter, err := adapters.Import(adapters.KeyGenericXLSX)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "preview failed")
			return
		}
		rows, report, parseErr := adapter.Parse(bytes.NewReader(sample), cfg)
		if parseErr != nil {
			var se adapters.StructuralError
			if errors.As(parseErr, &se) {
				out["error"] = se.Reason
				httpapi.WriteJSON(w, http.StatusOK, out)
				return
			}
			httpapi.WriteError(w, http.StatusInternalServerError, "preview failed")
			return
		}
		if len(rows) > sampleRows {
			rows = rows[:sampleRows]
		}
		out["rows"] = rows
		out["rowsRead"] = report.RowsRead
		out["rowsParsed"] = report.RowsParsed
		out["rejected"] = report.RejectedRows
		httpapi.WriteJSON(w, http.StatusOK, out)
	}
}

func listChannels(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "channel list failed")
			return
		}
		defer tx.Rollback(r.Context())

		rows, err := tx.Query(r.Context(), `
			SELECT id, name, code, id_scheme, adapter_key, active_import_format_version, status
			FROM channels WHERE tenant_id = current_tenant() ORDER BY name`)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "channel list failed")
			return
		}
		defer rows.Close()
		channels := []Channel{}
		for rows.Next() {
			var c Channel
			if err := rows.Scan(&c.ID, &c.Name, &c.Code, &c.IDScheme, &c.AdapterKey, &c.ActiveFormatVersion, &c.Status); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "channel list failed")
				return
			}
			channels = append(channels, c)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"channels": channels})
	}
}

func createChannel(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Name     string `json:"name"`
			Code     string `json:"code"`
			IDScheme string `json:"idScheme"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Name == "" || req.Code == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "name and code are required")
			return
		}
		if req.IDScheme != "ean" {
			req.IDScheme = "own"
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "channel create failed")
			return
		}
		defer tx.Rollback(r.Context())

		id := uuid.New()
		if _, err := tx.Exec(r.Context(), `
			INSERT INTO channels (tenant_id, id, name, code, id_scheme)
			VALUES (current_tenant(), $1, $2, $3, $4)`,
			id, req.Name, req.Code, req.IDScheme); err != nil {
			if isUniqueViolation(err) {
				httpapi.WriteError(w, http.StatusConflict, "a channel with this code already exists")
				return
			}
			httpapi.WriteError(w, http.StatusInternalServerError, "channel create failed")
			return
		}
		if err := tx.Commit(r.Context()); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "channel create failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{"id": id})
	}
}

func listStores(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		channelID, err := uuid.Parse(chi.URLParam(r, "channelID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid channel id")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "store list failed")
			return
		}
		defer tx.Rollback(r.Context())

		rows, err := tx.Query(r.Context(), `
			SELECT id, channel_id, store_code, name, city, address, auto_created, status
			FROM stores WHERE tenant_id = current_tenant() AND channel_id = $1 ORDER BY store_code`, channelID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "store list failed")
			return
		}
		defer rows.Close()
		stores := []Store{}
		for rows.Next() {
			var s Store
			if err := rows.Scan(&s.ID, &s.ChannelID, &s.StoreCode, &s.Name, &s.City, &s.Address, &s.AutoCreated, &s.Status); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "store list failed")
				return
			}
			stores = append(stores, s)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"stores": stores})
	}
}

// listArticles is the per-channel article view: every code this channel is
// known to use, whether or not it maps to an item. Mapped codes come from
// item_channel_links (with the agreed price and quality spec); unmapped ones
// come from still-open quarantine rows, so the view answers "every known code,
// mapped or quarantined" (FR-ITM-12) rather than only the happy path. A
// quarantined row carries no item, so itemId is null and the name is the raw
// text from the file.
func listArticles(d modules.Deps) http.HandlerFunc {
	type article struct {
		ID           uuid.UUID  `json:"id"`
		ItemID       *uuid.UUID `json:"itemId"`
		NameEn       string     `json:"nameEn"`
		NameHi       string     `json:"nameHi"`
		BaseUom      string     `json:"baseUom"`
		ChannelCode  string     `json:"channelCode"`
		ChannelName  string     `json:"channelName"`
		ChannelPrice *string    `json:"channelPrice"`
		QualitySpec  string     `json:"qualitySpec"`
		Status       string     `json:"status"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		channelID, err := uuid.Parse(chi.URLParam(r, "channelID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid channel id")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "article list failed")
			return
		}
		defer tx.Rollback(r.Context())
		// 10 columns in both arms, in the same order as the Scan below. The
		// quarantined arm dedupes by code (the same unknown code recurs on every
		// import) and drops any code that a link already covers, so a resolved
		// code shows once, as mapped.
		rows, err := tx.Query(r.Context(), `
			SELECT l.id, l.item_id, i.name_en, i.name_hi, i.base_uom,
			       l.channel_code, l.channel_name, l.channel_price::text, l.quality_spec, l.status,
			       i.name_en AS sort_key
			FROM item_channel_links l
			JOIN items i ON i.tenant_id = l.tenant_id AND i.id = l.item_id
			WHERE l.tenant_id = current_tenant() AND l.channel_id = $1
			UNION ALL
			SELECT DISTINCT ON (q.channel_code)
			       q.id, NULL::uuid, q.item_name, '', q.uom,
			       q.channel_code, '', NULL::text, '', 'quarantined',
			       q.channel_code AS sort_key
			FROM quarantine_rows q
			JOIN indents n ON n.tenant_id = q.tenant_id AND n.id = q.indent_id
			WHERE q.tenant_id = current_tenant() AND n.channel_id = $1
			  AND q.status = 'open'
			  AND NOT EXISTS (
			      SELECT 1 FROM item_channel_links l2
			      WHERE l2.tenant_id = q.tenant_id AND l2.channel_id = n.channel_id
			        AND l2.channel_code = q.channel_code)
			ORDER BY sort_key`, channelID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "article list failed")
			return
		}
		defer rows.Close()
		out := []article{}
		for rows.Next() {
			var a article
			// 11 targets for the 11 selected columns; sortKey is ordering-only.
			var sortKey string
			if err := rows.Scan(&a.ID, &a.ItemID, &a.NameEn, &a.NameHi, &a.BaseUom,
				&a.ChannelCode, &a.ChannelName, &a.ChannelPrice, &a.QualitySpec, &a.Status,
				&sortKey); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "article list failed")
				return
			}
			out = append(out, a)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"articles": out})
	}
}

func createStore(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		channelID, err := uuid.Parse(chi.URLParam(r, "channelID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid channel id")
			return
		}
		var req struct {
			StoreCode string `json:"storeCode"`
			Name      string `json:"name"`
			City      string `json:"city"`
			Address   string `json:"address"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.StoreCode == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "storeCode is required")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "store create failed")
			return
		}
		defer tx.Rollback(r.Context())

		id := uuid.New()
		if _, err := tx.Exec(r.Context(), `
			INSERT INTO stores (tenant_id, id, channel_id, store_code, name, city, address)
			VALUES (current_tenant(), $1, $2, $3, $4, $5, $6)`,
			id, channelID, req.StoreCode, req.Name, req.City, req.Address); err != nil {
			if isUniqueViolation(err) {
				httpapi.WriteError(w, http.StatusConflict, "this store code already exists for the channel")
				return
			}
			httpapi.WriteError(w, http.StatusInternalServerError, "store create failed")
			return
		}
		if err := tx.Commit(r.Context()); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "store create failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{"id": id})
	}
}

// patchStore edits a store's details and/or flips its active status
// (FR-CHN-03). Deactivation is a reversible soft state — the row, its code,
// and its order history are never removed, only excluded from future import
// mapping (see the ind module) until the store is reactivated. All fields are
// optional; only the ones supplied are changed (COALESCE partial update).
func patchStore(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		channelID, err := uuid.Parse(chi.URLParam(r, "channelID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid channel id")
			return
		}
		storeID, err := uuid.Parse(chi.URLParam(r, "storeID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid store id")
			return
		}
		var req struct {
			Name    *string `json:"name"`
			City    *string `json:"city"`
			Address *string `json:"address"`
			Status  *string `json:"status"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid request body")
			return
		}
		if req.Status != nil && *req.Status != "active" && *req.Status != "inactive" {
			httpapi.WriteError(w, http.StatusBadRequest, "status must be active or inactive")
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "store update failed")
			return
		}
		defer tx.Rollback(r.Context())

		tag, err := tx.Exec(r.Context(), `
			UPDATE stores SET
				name = COALESCE($3, name),
				city = COALESCE($4, city),
				address = COALESCE($5, address),
				status = COALESCE($6, status),
				updated_at = now()
			WHERE tenant_id = current_tenant() AND channel_id = $1 AND id = $2`,
			channelID, storeID, req.Name, req.City, req.Address, req.Status)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "store update failed")
			return
		}
		if tag.RowsAffected() == 0 {
			httpapi.WriteError(w, http.StatusNotFound, "store not found")
			return
		}
		if err := audit.Record(r.Context(), tx, caller.UserID, "store.updated",
			"store", storeID.String(), nil, req); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "store update failed")
			return
		}
		if err := tx.Commit(r.Context()); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "store update failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}

// patchChannel toggles a channel's operational status (FR-TEN-04): disabling a
// channel (status = 'inactive') takes effect immediately, because imports
// resolve the source channel only when it is active (ind.loadChannel), so a
// disabled channel stops accepting indents while its history stays intact. The
// change is reversible and audited.
func patchChannel(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		channelID, err := uuid.Parse(chi.URLParam(r, "channelID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid channel id")
			return
		}
		var req struct {
			Name   *string `json:"name"`
			Status *string `json:"status"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid request body")
			return
		}
		if req.Status != nil && *req.Status != "active" && *req.Status != "inactive" {
			httpapi.WriteError(w, http.StatusBadRequest, "status must be active or inactive")
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "channel update failed")
			return
		}
		defer tx.Rollback(r.Context())

		tag, err := tx.Exec(r.Context(), `
			UPDATE channels SET
				name = COALESCE($2, name),
				status = COALESCE($3, status),
				updated_at = now()
			WHERE tenant_id = current_tenant() AND id = $1`,
			channelID, req.Name, req.Status)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "channel update failed")
			return
		}
		if tag.RowsAffected() == 0 {
			httpapi.WriteError(w, http.StatusNotFound, "channel not found")
			return
		}
		if err := audit.Record(r.Context(), tx, caller.UserID, "channel.updated",
			"channel", channelID.String(), nil, req); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "channel update failed")
			return
		}
		if err := tx.Commit(r.Context()); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "channel update failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}

// deleteStore hard-removes a store, but only when it carries no transactional
// history (FR-CHN-06). Deactivation (via PATCH) is the reversible alternative
// that preserves history; a hard delete is reserved for mistakes — a store
// created in error before any order, dispatch, invoice, or segregation touched
// it. The guard checks the transactional store_id tables (pos, dispatch_lines,
// receivings, invoices, segregation_lines); config/link tables are ignored.
// When any of those reference the store the delete is blocked with a 409 that
// explains the deactivate alternative.
func deleteStore(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		channelID, err := uuid.Parse(chi.URLParam(r, "channelID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid channel id")
			return
		}
		storeID, err := uuid.Parse(chi.URLParam(r, "storeID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid store id")
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "store delete failed")
			return
		}
		defer tx.Rollback(ctx)

		var storeCode string
		if err := tx.QueryRow(ctx, `
			SELECT store_code FROM stores
			WHERE tenant_id = current_tenant() AND channel_id = $1 AND id = $2`,
			channelID, storeID).Scan(&storeCode); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "store not found")
			return
		}

		var inUse bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (SELECT 1 FROM pos WHERE tenant_id = current_tenant() AND store_id = $1)
			    OR EXISTS (SELECT 1 FROM dispatch_lines WHERE tenant_id = current_tenant() AND store_id = $1)
			    OR EXISTS (SELECT 1 FROM receivings WHERE tenant_id = current_tenant() AND store_id = $1)
			    OR EXISTS (SELECT 1 FROM invoices WHERE tenant_id = current_tenant() AND store_id = $1)
			    OR EXISTS (SELECT 1 FROM segregation_lines WHERE tenant_id = current_tenant() AND store_id = $1)`,
			storeID).Scan(&inUse); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "store delete failed")
			return
		}
		if inUse {
			httpapi.WriteError(w, http.StatusConflict,
				"Store "+storeCode+" has purchase/dispatch/invoice history and can't be deleted — deactivate it instead.")
			return
		}

		if _, err := tx.Exec(ctx, `
			DELETE FROM stores WHERE tenant_id = current_tenant() AND channel_id = $1 AND id = $2`,
			channelID, storeID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "store delete failed")
			return
		}
		if err := audit.Record(ctx, tx, caller.UserID, "store.deleted",
			"store", storeID.String(), map[string]any{"storeCode": storeCode}, nil); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "store delete failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "store delete failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}

// deleteChannel hard-removes a channel, but only when it has no stores and no
// transactional history of its own (FR-CHN-06). A channel with any store, any
// imported indent, or any invoice is blocked with a 409 — the seeded
// marketplaces (Blinkit, Flipkart, Zepto, Instamart) all carry stores, so they
// can never be deleted; only a freshly-created, empty channel is removable.
func deleteChannel(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		channelID, err := uuid.Parse(chi.URLParam(r, "channelID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid channel id")
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "channel delete failed")
			return
		}
		defer tx.Rollback(ctx)

		var name string
		if err := tx.QueryRow(ctx, `
			SELECT name FROM channels WHERE tenant_id = current_tenant() AND id = $1`,
			channelID).Scan(&name); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "channel not found")
			return
		}

		var inUse bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (SELECT 1 FROM stores WHERE tenant_id = current_tenant() AND channel_id = $1)
			    OR EXISTS (SELECT 1 FROM indents WHERE tenant_id = current_tenant() AND channel_id = $1)
			    OR EXISTS (SELECT 1 FROM invoices WHERE tenant_id = current_tenant() AND channel_id = $1)`,
			channelID).Scan(&inUse); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "channel delete failed")
			return
		}
		if inUse {
			httpapi.WriteError(w, http.StatusConflict,
				"Channel "+name+" has stores and transactional history and can't be deleted.")
			return
		}

		// No stores/indents/invoices, but a config-only channel may still carry
		// format versions and item links; remove those before the channel row so
		// the FK does not block the delete.
		if _, err := tx.Exec(ctx, `
			DELETE FROM channel_format_versions WHERE tenant_id = current_tenant() AND channel_id = $1`,
			channelID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "channel delete failed")
			return
		}
		if _, err := tx.Exec(ctx, `
			DELETE FROM item_channel_links WHERE tenant_id = current_tenant() AND channel_id = $1`,
			channelID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "channel delete failed")
			return
		}
		if _, err := tx.Exec(ctx, `
			DELETE FROM channels WHERE tenant_id = current_tenant() AND id = $1`,
			channelID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "channel delete failed")
			return
		}
		if err := audit.Record(ctx, tx, caller.UserID, "channel.deleted",
			"channel", channelID.String(), map[string]any{"name": name}, nil); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "channel delete failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "channel delete failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}

// storeReport summarises each store of a channel over the trailing 30 days
// (FR-CHN-07): ordered (SUM of po_lines.base_qty via pos→indents) versus
// delivered (dispatched minus not-sent and rejected-at-gate), and the fill
// percentage. It reuses the ordered/delivered logic from rtv's fill-rate
// handler, widening the single-date filter to a 30-day window
// (fulfilment_date >= CURRENT_DATE - INTERVAL '30 days') and scoping to this
// channel's stores. fillPct guards divide-by-zero (NULLIF) and renders "—"
// when nothing was ordered.
func storeReport(d modules.Deps) http.HandlerFunc {
	type row struct {
		StoreCode string `json:"storeCode"`
		Ordered   string `json:"ordered"`
		Delivered string `json:"delivered"`
		FillPct   string `json:"fillPct"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		channelID, err := uuid.Parse(chi.URLParam(r, "channelID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid channel id")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "store report failed")
			return
		}
		defer tx.Rollback(r.Context())

		rows, err := tx.Query(r.Context(), `
			WITH ordered AS (
				SELECT p.store_id, SUM(to_item_unit(pl.base_qty, pl.purchase_uom, itu.base_uom, itu.uom_conversions)) AS qty
				FROM po_lines pl
				JOIN pos p ON p.tenant_id = pl.tenant_id AND p.id = pl.po_id AND p.status = 'active'
				JOIN indents i ON i.tenant_id = pl.tenant_id AND i.id = p.indent_id AND i.status = 'active'
				JOIN items itu ON itu.tenant_id = pl.tenant_id AND itu.id = pl.item_id
				WHERE pl.tenant_id = current_tenant()
				  AND i.channel_id = $1
				  AND i.fulfilment_date >= CURRENT_DATE - INTERVAL '30 days'
				GROUP BY p.store_id
			), dispatched AS (
				SELECT dl.store_id, SUM(dl.qty) AS qty
				FROM dispatch_lines dl
				JOIN dispatches dsp ON dsp.tenant_id = dl.tenant_id AND dsp.id = dl.dispatch_id
				WHERE dl.tenant_id = current_tenant()
				  AND dsp.status = 'confirmed'
				  AND dsp.fulfilment_date >= CURRENT_DATE - INTERVAL '30 days'
				GROUP BY dl.store_id
			), undelivered AS (
				SELECT n.store_id, SUM(rl.qty) AS qty
				FROM rtv_lines rl
				JOIN rtv_notes n ON n.tenant_id = rl.tenant_id AND n.id = rl.rtv_note_id
				JOIN dispatches dsp ON dsp.tenant_id = rl.tenant_id AND dsp.id = n.dispatch_id
				WHERE rl.tenant_id = current_tenant()
				  AND rl.type IN ('not_sent', 'gate_rejected')
				  AND dsp.fulfilment_date >= CURRENT_DATE - INTERVAL '30 days'
				GROUP BY n.store_id
			)
			SELECT s.store_code,
			       trim_scale(COALESCE(o.qty, 0))::text,
			       trim_scale(COALESCE(d.qty, 0) - COALESCE(u.qty, 0))::text,
			       CASE WHEN COALESCE(o.qty, 0) = 0 THEN '—'
			            ELSE trim_scale(ROUND(100 * (COALESCE(d.qty, 0) - COALESCE(u.qty, 0)) / o.qty, 2))::text
			       END
			FROM stores s
			LEFT JOIN ordered o ON o.store_id = s.id
			LEFT JOIN dispatched d ON d.store_id = s.id
			LEFT JOIN undelivered u ON u.store_id = s.id
			WHERE s.tenant_id = current_tenant() AND s.channel_id = $1
			ORDER BY s.store_code`, channelID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "store report failed")
			return
		}
		defer rows.Close()
		out := []row{}
		for rows.Next() {
			var f row
			if err := rows.Scan(&f.StoreCode, &f.Ordered, &f.Delivered, &f.FillPct); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "store report failed")
				return
			}
			out = append(out, f)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"rows": out})
	}
}

// putImportFormat installs a new format configuration version and makes it
// active; earlier versions stay in history (FR-CHN-05). The config is
// validated by round-tripping through the adapter FormatConfig type.
func putImportFormat(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		channelID, err := uuid.Parse(chi.URLParam(r, "channelID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid channel id")
			return
		}
		var cfg adapters.FormatConfig
		if err := json.NewDecoder(r.Body).Decode(&cfg); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid format configuration")
			return
		}
		if len(cfg.Columns) == 0 || len(cfg.MandatoryFields) == 0 {
			httpapi.WriteError(w, http.StatusBadRequest, "columns and mandatory_fields are required")
			return
		}
		for _, f := range cfg.MandatoryFields {
			if _, ok := cfg.Columns[f]; !ok {
				httpapi.WriteError(w, http.StatusBadRequest, "mandatory field "+f+" has no column mapping")
				return
			}
		}

		id, _ := httpapi.IdentityFromContext(r.Context())
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "format update failed")
			return
		}
		defer tx.Rollback(r.Context())

		var next int
		if err := tx.QueryRow(r.Context(), `
			SELECT COALESCE(MAX(version), 0) + 1 FROM channel_format_versions
			WHERE tenant_id = current_tenant() AND channel_id = $1`, channelID).Scan(&next); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "format update failed")
			return
		}
		cfg.Version = next
		raw, _ := json.Marshal(cfg)
		if _, err := tx.Exec(r.Context(), `
			INSERT INTO channel_format_versions (tenant_id, id, channel_id, version, config, created_by)
			VALUES (current_tenant(), $1, $2, $3, $4, $5)`,
			uuid.New(), channelID, next, raw, id.UserID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "format update failed")
			return
		}
		tag, err := tx.Exec(r.Context(), `
			UPDATE channels SET active_import_format_version = $2, updated_at = now()
			WHERE tenant_id = current_tenant() AND id = $1`, channelID, next)
		if err != nil || tag.RowsAffected() == 0 {
			httpapi.WriteError(w, http.StatusNotFound, "channel not found")
			return
		}
		if err := audit.Record(r.Context(), tx, id.UserID, "channel.import_format_updated",
			"channel", channelID.String(),
			map[string]any{"version": next - 1}, map[string]any{"version": next}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "format update failed")
			return
		}
		if err := tx.Commit(r.Context()); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "format update failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"version": next})
	}
}

func formatHistory(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		channelID, err := uuid.Parse(chi.URLParam(r, "channelID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid channel id")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "history load failed")
			return
		}
		defer tx.Rollback(r.Context())

		rows, err := tx.Query(r.Context(), `
			SELECT version, config, created_at FROM channel_format_versions
			WHERE tenant_id = current_tenant() AND channel_id = $1 ORDER BY version DESC`, channelID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "history load failed")
			return
		}
		defer rows.Close()
		type version struct {
			Version   int             `json:"version"`
			Config    json.RawMessage `json:"config"`
			CreatedAt time.Time       `json:"createdAt"`
		}
		history := []version{}
		for rows.Next() {
			var v version
			if err := rows.Scan(&v.Version, &v.Config, &v.CreatedAt); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "history load failed")
				return
			}
			history = append(history, v)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"history": history})
	}
}

func isUniqueViolation(err error) bool {
	var pgErr interface{ SQLState() string }
	return errors.As(err, &pgErr) && pgErr.SQLState() == "23505"
}
