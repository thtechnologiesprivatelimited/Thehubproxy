package vnd

// The items a vendor supplies, from the vendor's side.
//
// The same item_vendors table request #4 built, read the other way round. That
// feature answers "who can supply this item" and is edited one item at a time
// on the item screen — right for an exception, slow for the truth, which is
// that one trader supplies forty things.
//
// So: open a vendor, see everything they supply, tick more, untick some. No new
// table, no second source of truth — the item screen and this screen are two
// views of one set, and either can undo the other.
//
// The preferred flag is the only new idea, and it is deliberately small: the
// vendor an item is NORMALLY bought from, used to pre-select at purchase time.
// Manual choice overrides it every time, and an item with none behaves exactly
// as it did before.

import (
	"encoding/json"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

type vendorItem struct {
	ItemID      uuid.UUID `json:"itemId"`
	NameEn      string    `json:"nameEn"`
	NameHi      string    `json:"nameHi"`
	ProductCode string    `json:"productCode"`
	BaseUOM     string    `json:"baseUom"`
	Assigned    bool      `json:"assigned"`
	// This vendor is the usual supplier for the item.
	Preferred bool `json:"preferred"`
	// Somebody ELSE is the usual supplier — so ticking preferred here would
	// take it from them, and the screen can say whose it is.
	PreferredElsewhere string `json:"preferredElsewhere"`
}

// listVendorItems returns every active item with whether this vendor supplies
// it, so one screen can both show the assignment and add to it.
func listVendorItems(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		vendorID, err := uuid.Parse(chi.URLParam(r, "vendorID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid vendor id")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "vendor items failed")
			return
		}
		defer tx.Rollback(r.Context())

		rows, err := tx.Query(r.Context(), `
			SELECT i.id, i.name_en, i.name_hi, i.product_code, i.base_uom,
			       (iv.vendor_id IS NOT NULL),
			       COALESCE(iv.is_preferred, FALSE),
			       COALESCE((SELECT v2.name FROM item_vendors iv2
			                 JOIN vendors v2 ON v2.tenant_id = iv2.tenant_id AND v2.id = iv2.vendor_id
			                 WHERE iv2.tenant_id = i.tenant_id AND iv2.item_id = i.id
			                   AND iv2.is_preferred AND iv2.vendor_id <> $1), '')
			FROM items i
			LEFT JOIN item_vendors iv
			       ON iv.tenant_id = i.tenant_id AND iv.item_id = i.id AND iv.vendor_id = $1
			WHERE i.tenant_id = current_tenant() AND i.status = 'active'
			ORDER BY (iv.vendor_id IS NOT NULL) DESC, i.name_en`, vendorID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "vendor items failed")
			return
		}
		defer rows.Close()
		out := []vendorItem{}
		for rows.Next() {
			var v vendorItem
			// 8 cols / 8 scans.
			if err := rows.Scan(&v.ItemID, &v.NameEn, &v.NameHi, &v.ProductCode, &v.BaseUOM,
				&v.Assigned, &v.Preferred, &v.PreferredElsewhere); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "vendor items failed")
				return
			}
			out = append(out, v)
		}
		if rows.Err() != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "vendor items failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"items": out})
	}
}

// setVendorItems assigns or unassigns items in bulk.
//
// A delta, not a replacement set: the list is every item in the catalogue, and
// sending back "these are the ones" would mean an operator who filtered to
// "tomato" and saved had just unassigned everything else. Explicit add and
// remove lists cannot do that.
func setVendorItems(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		vendorID, err := uuid.Parse(chi.URLParam(r, "vendorID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid vendor id")
			return
		}
		var req struct {
			Assign   []uuid.UUID `json:"assign"`
			Unassign []uuid.UUID `json:"unassign"`
			// Items for which this vendor becomes the usual supplier. Implies
			// assignment: you cannot normally buy from somebody who does not
			// supply it.
			Prefer   []uuid.UUID `json:"prefer"`
			Unprefer []uuid.UUID `json:"unprefer"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "nothing to change")
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "assignment failed")
			return
		}
		defer tx.Rollback(ctx)

		var vendorName string
		if err := tx.QueryRow(ctx, `
			SELECT name FROM vendors WHERE tenant_id = current_tenant() AND id = $1`,
			vendorID).Scan(&vendorName); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "vendor not found")
			return
		}

		for _, itemID := range req.Assign {
			if _, err := tx.Exec(ctx, `
				INSERT INTO item_vendors (tenant_id, item_id, vendor_id)
				VALUES (current_tenant(), $1, $2) ON CONFLICT DO NOTHING`,
				itemID, vendorID); err != nil {
				httpapi.WriteError(w, http.StatusBadRequest, "one of those items does not exist")
				return
			}
		}
		for _, itemID := range req.Unassign {
			if _, err := tx.Exec(ctx, `
				DELETE FROM item_vendors
				WHERE tenant_id = current_tenant() AND item_id = $1 AND vendor_id = $2`,
				itemID, vendorID); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "assignment failed")
				return
			}
		}
		for _, itemID := range req.Prefer {
			// One usual supplier per item: the previous one steps down in the
			// same statement, so the unique index is never momentarily broken.
			if _, err := tx.Exec(ctx, `
				UPDATE item_vendors SET is_preferred = FALSE
				WHERE tenant_id = current_tenant() AND item_id = $1 AND vendor_id <> $2`,
				itemID, vendorID); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "assignment failed")
				return
			}
			// Preferring implies supplying.
			if _, err := tx.Exec(ctx, `
				INSERT INTO item_vendors (tenant_id, item_id, vendor_id, is_preferred)
				VALUES (current_tenant(), $1, $2, TRUE)
				ON CONFLICT (tenant_id, item_id, vendor_id) DO UPDATE SET is_preferred = TRUE`,
				itemID, vendorID); err != nil {
				httpapi.WriteError(w, http.StatusBadRequest, "one of those items does not exist")
				return
			}
		}
		for _, itemID := range req.Unprefer {
			if _, err := tx.Exec(ctx, `
				UPDATE item_vendors SET is_preferred = FALSE
				WHERE tenant_id = current_tenant() AND item_id = $1 AND vendor_id = $2`,
				itemID, vendorID); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "assignment failed")
				return
			}
		}

		if err := audit.Record(ctx, tx, caller.UserID, "vendor.items_assigned", "vendor", vendorID.String(),
			nil, map[string]any{"vendor": vendorName,
				"assigned": len(req.Assign), "unassigned": len(req.Unassign),
				"preferred": len(req.Prefer), "unpreferred": len(req.Unprefer)}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "assignment failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "assignment failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"ok": true, "assigned": len(req.Assign), "unassigned": len(req.Unassign),
		})
	}
}
