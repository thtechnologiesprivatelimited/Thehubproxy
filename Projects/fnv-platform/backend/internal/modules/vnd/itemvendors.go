package vnd

// Which vendors supply which item (developer request #4).
//
// Purchase entry offered every vendor ever created, so the mandi run scrolled a
// list that grows forever and a wrong-vendor entry was one keystroke away. The
// association already existed in purchase history; this makes it explicit so it
// can also be curated — a new vendor associated before their first sale, one
// who stopped carrying an item removed without rewriting history.

import (
	"encoding/json"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

func linkItemVendor(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		itemID, err := uuid.Parse(chi.URLParam(r, "itemID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid item id")
			return
		}
		var req struct {
			VendorID uuid.UUID `json:"vendorId"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.VendorID == uuid.Nil {
			httpapi.WriteError(w, http.StatusBadRequest, "vendorId is required")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "link failed")
			return
		}
		defer tx.Rollback(r.Context())
		if _, err := tx.Exec(r.Context(), `
			INSERT INTO item_vendors (tenant_id, item_id, vendor_id)
			VALUES (current_tenant(), $1, $2) ON CONFLICT DO NOTHING`,
			itemID, req.VendorID); err != nil {
			httpapi.WriteError(w, http.StatusConflict, "that item or vendor does not exist")
			return
		}
		if err := tx.Commit(r.Context()); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "link failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{"ok": true})
	}
}

func unlinkItemVendor(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		itemID, err1 := uuid.Parse(chi.URLParam(r, "itemID"))
		vendorID, err2 := uuid.Parse(chi.URLParam(r, "vendorID"))
		if err1 != nil || err2 != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid id")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "unlink failed")
			return
		}
		defer tx.Rollback(r.Context())
		// Removing the association does not touch past purchases: those record
		// what happened, and this records what to offer next time.
		if _, err := tx.Exec(r.Context(), `
			DELETE FROM item_vendors
			WHERE tenant_id = current_tenant() AND item_id = $1 AND vendor_id = $2`,
			itemID, vendorID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "unlink failed")
			return
		}
		if err := tx.Commit(r.Context()); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "unlink failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}

// listItemVendors reads the associations THEMSELVES, not the filtered vendor
// list. The two are different questions and the difference matters: an item
// with no associations falls back to the whole book, so a filtered list and an
// unfiltered one can look identical. A curation screen that inferred the state
// by comparing list lengths would tell a business with no vendors yet that this
// item may be bought from nobody — the opposite of what the server does.
func listItemVendors(d modules.Deps) http.HandlerFunc {
	type row struct {
		VendorID uuid.UUID `json:"vendorId"`
		Name     string    `json:"name"`
		Status   string    `json:"status"`
		// The vendor this item is normally bought from, so the buy screen can
		// pre-select rather than making somebody choose the same trader forty
		// times. A manual choice still overrides it.
		Preferred bool `json:"preferred"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		itemID, err := uuid.Parse(chi.URLParam(r, "itemID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid item id")
			return
		}
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "item vendors failed")
			return
		}
		defer tx.Rollback(ctx)

		rows, err := tx.Query(ctx, `
			SELECT v.id, v.name, v.status, COALESCE(iv.is_preferred, FALSE)
			FROM item_vendors iv
			JOIN vendors v ON v.tenant_id = iv.tenant_id AND v.id = iv.vendor_id
			WHERE iv.tenant_id = current_tenant() AND iv.item_id = $1
			ORDER BY iv.is_preferred DESC, v.name`, itemID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "item vendors failed")
			return
		}
		defer rows.Close()
		out := []row{}
		for rows.Next() {
			var x row
			// 4 cols / 4 scans.
			if err := rows.Scan(&x.VendorID, &x.Name, &x.Status, &x.Preferred); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "item vendors failed")
				return
			}
			out = append(out, x)
		}
		if err := rows.Err(); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "item vendors failed")
			return
		}
		// An empty list is the fallback state, said out loud rather than left
		// for the client to work out.
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"vendors": out, "allVendorsOffered": len(out) == 0,
		})
	}
}
