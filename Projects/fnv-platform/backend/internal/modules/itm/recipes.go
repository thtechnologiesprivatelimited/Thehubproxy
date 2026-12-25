package itm

// Cut & Process recipes.
//
// A recipe ("Pooja Basket") is an ordinary item flagged is_recipe, with a bill
// of materials in recipe_components. It is created and edited here rather than
// on the normal item form because the thing that matters about it — the
// components — has no place there, and because a basket wants none of the
// item form's produce settings (rate bands, catch weight, wastage).

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

// errBadComponent signals writeComponents already wrote the HTTP error.
var errBadComponent = errors.New("bad recipe component")

// RegisterRecipes adds the Cut & Process endpoints. Called from Register.
func RegisterRecipes(reg *httpapi.Registrar, d modules.Deps) {
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/recipes", Module: rbac.ITM, Need: rbac.Read, Handler: listRecipes(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/recipes", Module: rbac.ITM, Need: rbac.Write, Handler: createRecipe(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPut, Pattern: "/recipes/{itemID}", Module: rbac.ITM, Need: rbac.Write, Handler: updateRecipe(d)})
	reg.Handle(httpapi.Route{Method: http.MethodDelete, Pattern: "/recipes/{itemID}", Module: rbac.ITM, Need: rbac.Full, Handler: deleteRecipe(d)})
}

type recipeComponentIn struct {
	ComponentItemID uuid.UUID `json:"componentItemId"`
	Qty             string    `json:"qty"`
	UOM             string    `json:"uom"`
}

type recipeComponentOut struct {
	ComponentItemID uuid.UUID `json:"componentItemId"`
	NameEn          string    `json:"nameEn"`
	BaseUOM         string    `json:"baseUom"`
	Qty             string    `json:"qty"`
	UOM             string    `json:"uom"`
}

type recipeLinkOut struct {
	LinkID      uuid.UUID `json:"linkId"`
	ChannelID   uuid.UUID `json:"channelId"`
	ChannelName string    `json:"channelName"`
	ChannelCode string    `json:"channelCode"`
}

type recipeOut struct {
	ItemID      uuid.UUID            `json:"itemId"`
	ProductCode string               `json:"productCode"`
	NameEn      string               `json:"nameEn"`
	BaseUOM     string               `json:"baseUom"`
	Status      string               `json:"status"`
	Components  []recipeComponentOut `json:"components"`
	// The marketplace SKU codes an indent maps to this basket under.
	Channels []recipeLinkOut `json:"channels"`
}

func listRecipes(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "recipes failed")
			return
		}
		defer tx.Rollback(r.Context())

		rows, err := tx.Query(r.Context(), `
			SELECT i.id, i.product_code, i.name_en, i.base_uom, i.status
			FROM items i
			WHERE i.tenant_id = current_tenant() AND i.is_recipe = true
			ORDER BY i.status, i.name_en`)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "recipes failed")
			return
		}
		defer rows.Close()
		out := []recipeOut{}
		idx := map[uuid.UUID]int{}
		for rows.Next() {
			var rc recipeOut
			if err := rows.Scan(&rc.ItemID, &rc.ProductCode, &rc.NameEn, &rc.BaseUOM, &rc.Status); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "recipes failed")
				return
			}
			rc.Components = []recipeComponentOut{}
			rc.Channels = []recipeLinkOut{}
			idx[rc.ItemID] = len(out)
			out = append(out, rc)
		}
		if err := rows.Err(); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "recipes failed")
			return
		}

		cRows, err := tx.Query(r.Context(), `
			SELECT rc.recipe_item_id, rc.component_item_id, ci.name_en, ci.base_uom,
			       trim_scale(rc.qty)::text, rc.uom
			FROM recipe_components rc
			JOIN items ci ON ci.tenant_id = rc.tenant_id AND ci.id = rc.component_item_id
			WHERE rc.tenant_id = current_tenant()
			ORDER BY ci.name_en`)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "recipes failed")
			return
		}
		defer cRows.Close()
		for cRows.Next() {
			var recipeID uuid.UUID
			var c recipeComponentOut
			if err := cRows.Scan(&recipeID, &c.ComponentItemID, &c.NameEn, &c.BaseUOM, &c.Qty, &c.UOM); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "recipes failed")
				return
			}
			if i, ok := idx[recipeID]; ok {
				out[i].Components = append(out[i].Components, c)
			}
		}

		lRows, err := tx.Query(r.Context(), `
			SELECT l.item_id, l.id, l.channel_id, l.channel_name, l.channel_code
			FROM item_channel_links l
			JOIN items i ON i.tenant_id = l.tenant_id AND i.id = l.item_id AND i.is_recipe = true
			WHERE l.tenant_id = current_tenant()
			ORDER BY l.channel_code`)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "recipes failed")
			return
		}
		defer lRows.Close()
		for lRows.Next() {
			var recipeID uuid.UUID
			var l recipeLinkOut
			if err := lRows.Scan(&recipeID, &l.LinkID, &l.ChannelID, &l.ChannelName, &l.ChannelCode); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "recipes failed")
				return
			}
			if i, ok := idx[recipeID]; ok {
				out[i].Channels = append(out[i].Channels, l)
			}
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"recipes": out})
	}
}

func createRecipe(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ProductCode  string              `json:"productCode"`
			NameEn       string              `json:"nameEn"`
			NameHi       string              `json:"nameHi"`
			BaseUOM      string              `json:"baseUom"`
			Components   []recipeComponentIn `json:"components"`
			ChannelLinks []linkInput         `json:"channelLinks"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || strings.TrimSpace(req.NameEn) == "" || strings.TrimSpace(req.ProductCode) == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "productCode and nameEn are required")
			return
		}
		if len(req.Components) == 0 {
			httpapi.WriteError(w, http.StatusBadRequest, "a recipe needs at least one component")
			return
		}
		// A basket is counted, not weighed, unless told otherwise.
		if req.BaseUOM == "" {
			req.BaseUOM = "piece"
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "recipe create failed")
			return
		}
		defer tx.Rollback(ctx)

		id := uuid.New()
		if _, err := tx.Exec(ctx, `
			INSERT INTO items (tenant_id, id, product_code, name_en, name_hi, category, base_uom, is_recipe)
			VALUES (current_tenant(), $1, $2, $3, $4, 'Basket', $5, true)`,
			id, strings.TrimSpace(req.ProductCode), strings.TrimSpace(req.NameEn), req.NameHi, req.BaseUOM); err != nil {
			if isUniqueViolation(err) {
				httpapi.WriteError(w, http.StatusConflict, "an item with product code "+req.ProductCode+" already exists")
				return
			}
			httpapi.WriteError(w, http.StatusBadRequest, "recipe create failed")
			return
		}
		if err := writeComponents(ctx, tx, w, id, req.Components); err != nil {
			return // writeComponents already wrote the error
		}
		// Channel codes so an indent under this basket's code is recognised.
		for _, in := range req.ChannelLinks {
			if in.ChannelID == uuid.Nil && strings.TrimSpace(in.ChannelCode) == "" {
				continue
			}
			if strings.TrimSpace(in.ChannelName) == "" {
				in.ChannelName = req.NameEn
			}
			if _, err := addLinkTx(ctx, tx, id, in, caller.UserID); err != nil {
				writeLinkError(w, err, "recipe create failed")
				return
			}
		}
		if err := audit.Record(ctx, tx, caller.UserID, "recipe.created", "item", id.String(), nil, req); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "recipe create failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "recipe create failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{"id": id})
	}
}

func updateRecipe(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		itemID, err := uuid.Parse(chi.URLParam(r, "itemID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid item id")
			return
		}
		var req struct {
			NameEn     string              `json:"nameEn"`
			Components []recipeComponentIn `json:"components"`
			// Optional: when present, the basket's channel codes are reconciled to
			// exactly this set (codes added, ones no longer listed removed). Absent
			// (nil) leaves the existing codes untouched, so an older edit form that
			// does not send them cannot wipe them.
			ChannelLinks *[]linkInput `json:"channelLinks"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid body")
			return
		}
		if len(req.Components) == 0 {
			httpapi.WriteError(w, http.StatusBadRequest, "a recipe needs at least one component")
			return
		}
		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "recipe update failed")
			return
		}
		defer tx.Rollback(ctx)

		tag, err := tx.Exec(ctx, `
			UPDATE items SET name_en = COALESCE(NULLIF($2, ''), name_en), updated_at = now()
			WHERE tenant_id = current_tenant() AND id = $1 AND is_recipe = true`,
			itemID, strings.TrimSpace(req.NameEn))
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "recipe update failed")
			return
		}
		if tag.RowsAffected() == 0 {
			httpapi.WriteError(w, http.StatusNotFound, "no such recipe")
			return
		}
		// Full replace of the bill of materials.
		if _, err := tx.Exec(ctx, `
			DELETE FROM recipe_components WHERE tenant_id = current_tenant() AND recipe_item_id = $1`, itemID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "recipe update failed")
			return
		}
		if err := writeComponents(ctx, tx, w, itemID, req.Components); err != nil {
			return
		}
		// Reconcile the marketplace SKU codes so an indent under any of them is
		// recognised as this basket (is_recipe) — routed to Cut & Process and
		// exploded into component demand, never bought as a plain item.
		if req.ChannelLinks != nil {
			if err := reconcileRecipeLinks(ctx, tx, w, itemID, *req.ChannelLinks, caller.UserID, req.NameEn); err != nil {
				return // reconcileRecipeLinks already wrote the error
			}
		}
		if err := audit.Record(ctx, tx, caller.UserID, "recipe.updated", "item", itemID.String(), nil, req); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "recipe update failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "recipe update failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}

func deleteRecipe(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		itemID, err := uuid.Parse(chi.URLParam(r, "itemID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid item id")
			return
		}
		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "recipe delete failed")
			return
		}
		defer tx.Rollback(ctx)
		// Soft delete: the basket keeps its history but drops out of everything.
		tag, err := tx.Exec(ctx, `
			UPDATE items SET status = 'inactive', updated_at = now()
			WHERE tenant_id = current_tenant() AND id = $1 AND is_recipe = true`, itemID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "recipe delete failed")
			return
		}
		if tag.RowsAffected() == 0 {
			httpapi.WriteError(w, http.StatusNotFound, "no such recipe")
			return
		}
		if err := audit.Record(ctx, tx, caller.UserID, "recipe.deleted", "item", itemID.String(), nil, nil); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "recipe delete failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "recipe delete failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}

// reconcileRecipeLinks makes the basket's channel codes exactly match `want`:
// codes present now but no longer wanted are removed (their pricing cascades
// away), and wanted codes not present yet are added. Matching is by channel +
// code, case-folded, so re-saving an unchanged set touches nothing. On any bad
// input it writes the HTTP error itself and returns a non-nil error so the
// caller stops (the caller's defer rolls the transaction back).
func reconcileRecipeLinks(
	ctx context.Context, tx pgx.Tx, w http.ResponseWriter,
	itemID uuid.UUID, want []linkInput, callerID uuid.UUID, nameFallback string,
) error {
	key := func(ch uuid.UUID, code string) string {
		return ch.String() + "|" + strings.ToLower(strings.TrimSpace(code))
	}
	rows, err := tx.Query(ctx, `
		SELECT id, channel_id, channel_code FROM item_channel_links
		WHERE tenant_id = current_tenant() AND item_id = $1`, itemID)
	if err != nil {
		httpapi.WriteError(w, http.StatusInternalServerError, "recipe update failed")
		return err
	}
	type existingLink struct {
		id, channelID uuid.UUID
		code          string
	}
	existing := map[string]existingLink{} // channel+code -> link
	for rows.Next() {
		var id, ch uuid.UUID
		var code string
		if err := rows.Scan(&id, &ch, &code); err != nil {
			rows.Close()
			httpapi.WriteError(w, http.StatusInternalServerError, "recipe update failed")
			return err
		}
		existing[key(ch, code)] = existingLink{id: id, channelID: ch, code: code}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		httpapi.WriteError(w, http.StatusInternalServerError, "recipe update failed")
		return err
	}

	wanted := map[string]bool{}
	for _, in := range want {
		if in.ChannelID == uuid.Nil || strings.TrimSpace(in.ChannelCode) == "" {
			continue
		}
		k := key(in.ChannelID, in.ChannelCode)
		wanted[k] = true
		if _, ok := existing[k]; ok {
			continue // already mapped — leave it (and its pricing) alone
		}
		if strings.TrimSpace(in.ChannelName) == "" {
			in.ChannelName = nameFallback
		}
		if _, err := addLinkTx(ctx, tx, itemID, in, callerID); err != nil {
			writeLinkError(w, err, "recipe update failed")
			return err
		}
	}
	for k, e := range existing {
		if wanted[k] {
			continue
		}
		// Remove the link, then undo its downstream effects the same way the
		// item screen's Unmap does — the ordered lines this code produced go, its
		// quarantine rows reopen, and the affected days' buy plans are rebuilt.
		if _, err := tx.Exec(ctx, `
			DELETE FROM item_channel_links
			WHERE tenant_id = current_tenant() AND id = $1 AND item_id = $2`, e.id, itemID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "recipe update failed")
			return err
		}
		if _, _, _, err := unmapCodeEffects(ctx, tx, itemID, e.code, e.channelID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "recipe update failed")
			return err
		}
	}
	return nil
}

// writeComponents validates and inserts a recipe's bill of materials. On a bad
// input it writes the HTTP error itself and returns a non-nil error so the
// caller stops; the transaction is rolled back by the caller's defer.
func writeComponents(ctx context.Context, tx pgx.Tx, w http.ResponseWriter, recipeID uuid.UUID, comps []recipeComponentIn) error {
	seen := map[uuid.UUID]bool{}
	for _, c := range comps {
		if c.ComponentItemID == uuid.Nil {
			httpapi.WriteError(w, http.StatusBadRequest, "every component needs an item")
			return errBadComponent
		}
		if c.ComponentItemID == recipeID {
			httpapi.WriteError(w, http.StatusBadRequest, "a basket cannot contain itself")
			return errBadComponent
		}
		if seen[c.ComponentItemID] {
			httpapi.WriteError(w, http.StatusBadRequest, "the same component is listed twice")
			return errBadComponent
		}
		seen[c.ComponentItemID] = true
		qty, err := dec.New(c.Qty)
		if err != nil || !qty.IsPositive() {
			httpapi.WriteError(w, http.StatusBadRequest, "each component qty must be more than zero")
			return errBadComponent
		}
		uom := strings.TrimSpace(c.UOM)
		if uom == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "each component needs a unit")
			return errBadComponent
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO recipe_components (tenant_id, recipe_item_id, component_item_id, qty, uom)
			VALUES (current_tenant(), $1, $2, $3, $4)`,
			recipeID, c.ComponentItemID, qty, uom); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "recipe component failed; check the component item")
			return errBadComponent
		}
	}
	return nil
}
