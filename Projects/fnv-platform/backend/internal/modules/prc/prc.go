// Package prc implements the Pricing screen: the landed price of one
// marketplace SKU, built from what the purchaser actually paid plus the costs
// of getting it into a pack and onto a van.
//
// One row per marketplace SKU — the channel link. Green Chilli has two Flipkart
// listings at 75 g and 200 g, and they stay separate: the pack size multiplies
// the material cost, so their landed prices genuinely differ and one figure
// could not be true of both.
//
// The code shown is the CHANNEL's own code for the item, because this screen is
// used alongside a marketplace conversation. The pack size is seeded from the
// link but editable, since pricing may be done against a different pack.
//
// The manual figures are deliberately inert: nothing outside this package reads
// pricing_inputs, so changing a margin here cannot move a rate band, a buying
// suggestion or an invoice.
package prc

import (
	"context"
	"encoding/json"
	"log"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/export"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
	"github.com/netsphere/fnv-platform/backend/internal/platform/uom"
)

func Register(reg *httpapi.Registrar, d modules.Deps) {
	// Pricing is commercial, not operational: the same permission that governs
	// items, so a supervisor can read it and only an Admin can change a margin.
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/pricing", Module: rbac.ITM, Need: rbac.Read, Handler: list(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPut, Pattern: "/pricing/{linkID}", Module: rbac.ITM, Need: rbac.Write, Handler: upsert(d)})
	// Clears this SKU's manual figures. It does NOT delete the item or the
	// marketplace listing — those are the Items screen's job, and quietly
	// removing a SKU from a pricing screen would be a surprising way to lose
	// a marketplace mapping.
	reg.Handle(httpapi.Route{Method: http.MethodDelete, Pattern: "/pricing/{linkID}", Module: rbac.ITM, Need: rbac.Write, Handler: clear(d)})
}

// row is one marketplace SKU priced end to end. The fetched figures are strings
// because every decimal on this wire is (dec.D serialises as a string); sending
// them as numbers here would be the one exception nobody expects.
type row struct {
	LinkID uuid.UUID `json:"linkId"`
	ItemID uuid.UUID `json:"itemId"`
	// OUR code for the item, the one used everywhere else in the system.
	ProductCode string `json:"productCode"`
	// The MARKETPLACE's code for the same thing. Both are shown: one is how
	// this business refers to the item, the other is how Blinkit or Flipkart
	// does, and a pricing conversation uses whichever the other side speaks.
	ChannelCode string `json:"channelCode"`
	NameEn      string `json:"nameEn"`
	Channel     string `json:"channel"`
	Category    string `json:"category"`
	BaseUOM     string `json:"baseUom"`
	// A Cut & Process basket. Its base price is the summed cost of its
	// components rather than a purchase rate of its own, since it is never bought.
	IsRecipe bool `json:"isRecipe"`

	// What the purchaser last paid, per base unit. Null when this item has
	// never been bought — the screen says so rather than pricing from zero,
	// because a landed price built on a missing cost is worse than none.
	BasePrice *string `json:"basePrice"`
	// Base units in one pack. Seeded from the channel link, but editable here —
	// the link's figure is what the marketplace ordered in, and pricing may be
	// done against a different pack. An override is stored on the pricing row.
	PackQty *string `json:"packQty"`

	GradingPct       string `json:"gradingPct"`
	GradingMode      string `json:"gradingMode"`
	VendorMargin     string `json:"vendorMargin"`
	VendorMarginMode string `json:"vendorMarginMode"`
	PackagingCost    string `json:"packagingCost"`
	LabourCost       string `json:"labourCost"`
	TransitCost      string `json:"transitCost"`

	// Computed. Null whenever an input it depends on is missing, so a blank
	// cell means "cannot be worked out", never "zero".
	FinalLP *string `json:"finalLp"`
	// The arithmetic, in order, so the screen can show its working. A landed
	// price nobody can check is a number nobody will trust.
	Steps []step `json:"steps"`
}

type step struct {
	Label string `json:"label"`
	Value string `json:"value"`
}

func list(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "pricing failed")
			return
		}
		defer tx.Rollback(r.Context())

		// The base price is the purchaser's most recent rate for the item, in
		// the item's own unit. DISTINCT ON beats MAX() here: MAX would take the
		// dearest rate ever paid, not the current one.
		//
		// 17 cols / 17 scans.
		rows, err := tx.Query(r.Context(), `
			WITH latest_rate AS (
				SELECT DISTINCT ON (pl.item_id)
				       pl.item_id,
				       CASE WHEN pl.uom = i.base_uom THEN pl.rate ELSE NULL END AS rate
				FROM purchase_lines pl
				JOIN purchases p ON p.tenant_id = pl.tenant_id AND p.id = pl.purchase_id
				                AND p.status = 'active'
				JOIN items i ON i.tenant_id = pl.tenant_id AND i.id = pl.item_id
				WHERE pl.tenant_id = current_tenant()
				ORDER BY pl.item_id, p.purchase_datetime DESC
			)
			SELECT l.id, i.id, i.product_code, l.channel_code, i.name_en, c.name, i.category,
			       i.is_recipe,
			       -- The pricing override when set, else the item's own base unit.
			       COALESCE(pi.base_uom, i.base_uom),
			       -- The pricing override when set, else the purchaser's latest rate.
			       trim_scale(COALESCE(pi.base_price, lr.rate))::text,
			       -- The pricing override when set, else the link's own pack size.
			       trim_scale(COALESCE(pi.pack_qty, l.pack_qty))::text,
			       trim_scale(COALESCE(pi.grading_pct, 0))::text,
			       COALESCE(pi.grading_mode, 'pct'),
			       trim_scale(COALESCE(pi.vendor_margin, 0))::text,
			       COALESCE(pi.vendor_margin_mode, 'pct'),
			       trim_scale(COALESCE(pi.packaging_cost, 0))::text,
			       trim_scale(COALESCE(pi.labour_cost, 0))::text,
			       trim_scale(COALESCE(pi.transit_cost, 0))::text
			FROM item_channel_links l
			JOIN items i    ON i.tenant_id = l.tenant_id AND i.id = l.item_id
			JOIN channels c ON c.tenant_id = l.tenant_id AND c.id = l.channel_id
			LEFT JOIN pricing_inputs pi ON pi.tenant_id = l.tenant_id AND pi.link_id = l.id
			LEFT JOIN latest_rate lr    ON lr.item_id = l.item_id
			WHERE l.tenant_id = current_tenant() AND l.status = 'active' AND i.status = 'active'
			ORDER BY i.name_en, c.name, l.pack_qty`)
		if err != nil {
			// The client gets a generic message — SQL should not leak — but the
			// cause belongs in the log. Without this a missing column and a
			// permissions failure were indistinguishable from the outside, and
			// diagnosing one meant guessing.
			log.Printf("pricing list: %v", err)
			httpapi.WriteError(w, http.StatusInternalServerError, "pricing failed")
			return
		}
		defer rows.Close()

		out := []row{}
		for rows.Next() {
			var x row
			// 18 cols / 18 scans.
			if err := rows.Scan(&x.LinkID, &x.ItemID, &x.ProductCode, &x.ChannelCode, &x.NameEn, &x.Channel,
				&x.Category, &x.IsRecipe, &x.BaseUOM, &x.BasePrice, &x.PackQty,
				&x.GradingPct, &x.GradingMode, &x.VendorMargin, &x.VendorMarginMode,
				&x.PackagingCost, &x.LabourCost, &x.TransitCost); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "pricing failed")
				return
			}
			out = append(out, x)
		}
		if err := rows.Err(); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "pricing failed")
			return
		}

		// A basket is never bought, so it has no purchase rate of its own. When no
		// manual base price is set, derive it from what its components cost —
		// each component's latest rate times how much of it one basket holds — so
		// the landed price builds up from real figures instead of showing blank.
		recipeIDs := []uuid.UUID{}
		for i := range out {
			if out[i].IsRecipe && out[i].BasePrice == nil {
				recipeIDs = append(recipeIDs, out[i].ItemID)
			}
		}
		if len(recipeIDs) > 0 {
			cost, err := recipeBaseCost(r.Context(), tx, recipeIDs)
			if err != nil {
				log.Printf("pricing recipe cost: %v", err)
				httpapi.WriteError(w, http.StatusInternalServerError, "pricing failed")
				return
			}
			for i := range out {
				if out[i].IsRecipe && out[i].BasePrice == nil {
					if c, ok := cost[out[i].ItemID]; ok {
						out[i].BasePrice = &c
					}
				}
			}
		}
		for i := range out {
			out[i].FinalLP, out[i].Steps = landedPrice(out[i])
		}
		// Same rows, three renderings. Built from the SAME slice the JSON uses,
		// so a downloaded price list can never disagree with the screen.
		switch export.Wanted(r) {
		case export.XLSX:
			export.WriteXLSX(w, "pricing", export.Label(), exportHeaders, exportRows(out))
			return
		case export.PDF:
			export.WritePDF(w, "Pricing — landed price per marketplace pack",
				export.Label(), exportHeaders, exportRows(out))
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"rows": out})
	}
}

func upsert(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		linkID, err := uuid.Parse(chi.URLParam(r, "linkID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid link id")
			return
		}
		var req struct {
			BasePrice        string `json:"basePrice"`
			BaseUOM          string `json:"baseUom"`
			PackQty          string `json:"packQty"`
			GradingPct       string `json:"gradingPct"`
			GradingMode      string `json:"gradingMode"`
			VendorMargin     string `json:"vendorMargin"`
			VendorMarginMode string `json:"vendorMarginMode"`
			PackagingCost    string `json:"packagingCost"`
			LabourCost       string `json:"labourCost"`
			TransitCost      string `json:"transitCost"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid body")
			return
		}
		for _, m := range []*string{&req.VendorMarginMode, &req.GradingMode} {
			if *m == "" {
				*m = "pct"
			}
			if *m != "pct" && *m != "inr" {
				httpapi.WriteError(w, http.StatusBadRequest, "mode must be pct or inr")
				return
			}
		}
		// A blank base unit means "use the item's own" and is stored as NULL. When
		// one is given it has to be a real unit — the same short list the item
		// form offers, so the two screens cannot disagree about what a unit is.
		if req.BaseUOM != "" && !validBaseUOM[req.BaseUOM] {
			httpapi.WriteError(w, http.StatusBadRequest, "baseUom must be kg, piece, bunch or dozen")
			return
		}
		// Every figure is a cost or a percentage: negative is not a discount,
		// it is a typo that would quietly reduce a landed price.
		vals := map[string]string{
			"basePrice": req.BasePrice, "packQty": req.PackQty,
			"gradingPct": req.GradingPct, "vendorMargin": req.VendorMargin,
			"packagingCost": req.PackagingCost, "labourCost": req.LabourCost,
			"transitCost": req.TransitCost,
		}
		for name, v := range vals {
			n, err := dec.New(orZero(v))
			if err != nil || n.IsNegative() {
				httpapi.WriteError(w, http.StatusBadRequest, name+" must be zero or more")
				return
			}
		}
		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "pricing failed")
			return
		}
		defer tx.Rollback(ctx)

		tag, err := tx.Exec(ctx, `
			INSERT INTO pricing_inputs (tenant_id, link_id, base_price, base_uom, pack_qty,
				grading_pct, grading_mode, vendor_margin, vendor_margin_mode,
				packaging_cost, labour_cost, transit_cost, updated_by, updated_at)
			SELECT current_tenant(), $1, NULLIF($2, '')::numeric, NULLIF($3, ''), NULLIF($4, '')::numeric,
				$5, $6, $7, $8, $9, $10, $11, $12, now()
			WHERE EXISTS (SELECT 1 FROM item_channel_links
			              WHERE tenant_id = current_tenant() AND id = $1)
			ON CONFLICT (tenant_id, link_id) DO UPDATE SET
				base_price = EXCLUDED.base_price,
				base_uom = EXCLUDED.base_uom,
				pack_qty = EXCLUDED.pack_qty,
				grading_pct = EXCLUDED.grading_pct,
				grading_mode = EXCLUDED.grading_mode,
				vendor_margin = EXCLUDED.vendor_margin,
				vendor_margin_mode = EXCLUDED.vendor_margin_mode,
				packaging_cost = EXCLUDED.packaging_cost,
				labour_cost = EXCLUDED.labour_cost,
				transit_cost = EXCLUDED.transit_cost,
				updated_by = EXCLUDED.updated_by,
				updated_at = now()`,
			linkID, req.BasePrice, req.BaseUOM, req.PackQty,
			orZero(req.GradingPct), req.GradingMode,
			orZero(req.VendorMargin), req.VendorMarginMode,
			orZero(req.PackagingCost), orZero(req.LabourCost), orZero(req.TransitCost), caller.UserID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "pricing failed")
			return
		}
		// The WHERE EXISTS above writes nothing for an unknown link rather than
		// failing on the foreign key, so a missing SKU reads as 404 not 500.
		if tag.RowsAffected() == 0 {
			httpapi.WriteError(w, http.StatusNotFound, "no such marketplace SKU")
			return
		}
		if err := audit.Record(ctx, tx, caller.UserID, "pricing.updated", "item_channel_link",
			linkID.String(), nil, req); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "pricing failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "pricing failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}

// recipeBaseCost returns each basket's material cost — the sum over its
// components of (the component's latest purchase rate × how much of it one
// basket holds, in the component's own unit). A basket with any component that
// has never been bought is omitted: a cost built on a missing rate would be
// wrong, and a blank base price is the truer answer.
func recipeBaseCost(ctx context.Context, tx pgx.Tx, recipeIDs []uuid.UUID) (map[uuid.UUID]string, error) {
	rows, err := tx.Query(ctx, `
		WITH latest_rate AS (
			SELECT DISTINCT ON (pl.item_id) pl.item_id,
			       CASE WHEN pl.uom = i.base_uom THEN pl.rate ELSE NULL END AS rate
			FROM purchase_lines pl
			JOIN purchases p ON p.tenant_id = pl.tenant_id AND p.id = pl.purchase_id
			                AND p.status = 'active'
			JOIN items i ON i.tenant_id = pl.tenant_id AND i.id = pl.item_id
			WHERE pl.tenant_id = current_tenant()
			ORDER BY pl.item_id, p.purchase_datetime DESC
		)
		SELECT rc.recipe_item_id, trim_scale(rc.qty)::text, rc.uom,
		       ci.base_uom, ci.uom_conversions, trim_scale(lr.rate)::text
		FROM recipe_components rc
		JOIN items ci ON ci.tenant_id = rc.tenant_id AND ci.id = rc.component_item_id
		LEFT JOIN latest_rate lr ON lr.item_id = rc.component_item_id
		WHERE rc.tenant_id = current_tenant() AND rc.recipe_item_id = ANY($1)`, recipeIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	sum := map[uuid.UUID]dec.D{}
	missing := map[uuid.UUID]bool{}
	for rows.Next() {
		var recipeID uuid.UUID
		var qtyStr, uomStr, compBase string
		var conv []byte
		var rateStr *string
		if err := rows.Scan(&recipeID, &qtyStr, &uomStr, &compBase, &conv, &rateStr); err != nil {
			return nil, err
		}
		if _, seen := sum[recipeID]; !seen {
			sum[recipeID] = dec.Zero
		}
		if rateStr == nil {
			missing[recipeID] = true
			continue
		}
		perBasket, ok := uom.ToItemUnit(dec.MustNew(qtyStr), uomStr, compBase, conv, nil)
		if !ok {
			missing[recipeID] = true
			continue
		}
		rate, err := dec.New(*rateStr)
		if err != nil {
			missing[recipeID] = true
			continue
		}
		sum[recipeID] = sum[recipeID].Add(rate.Mul(perBasket))
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := map[uuid.UUID]string{}
	for id, total := range sum {
		if missing[id] {
			continue
		}
		out[id] = dec.Money(total).String()
	}
	return out, nil
}

// validBaseUOM is the short list of units the item form offers. The pricing
// override is checked against the same set so the two screens cannot disagree
// about what counts as a unit.
var validBaseUOM = map[string]bool{
	"kg": true, "piece": true, "bunch": true, "dozen": true,
}

func orZero(s string) string {
	if s == "" {
		return "0"
	}
	return s
}

// clear removes this SKU's manual pricing figures, returning the row to its
// unpriced state. The item and the marketplace listing are untouched: this
// screen prices things, it does not own them.
func clear(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		linkID, err := uuid.Parse(chi.URLParam(r, "linkID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid link id")
			return
		}
		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "pricing failed")
			return
		}
		defer tx.Rollback(ctx)

		if _, err := tx.Exec(ctx, `
			DELETE FROM pricing_inputs
			WHERE tenant_id = current_tenant() AND link_id = $1`, linkID); err != nil {
			log.Printf("pricing clear: %v", err)
			httpapi.WriteError(w, http.StatusInternalServerError, "pricing failed")
			return
		}
		if err := audit.Record(ctx, tx, caller.UserID, "pricing.cleared", "item_channel_link",
			linkID.String(), nil, nil); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "pricing failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "pricing failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}

var exportHeaders = []string{
	"Item code", "Channel code", "Item name", "Channel", "Base price",
	"UOM", "Grading", "Vendor margin", "Packaging", "Labour", "Transit", "Final LP",
}

// exportRows flattens the priced rows for a spreadsheet or PDF.
//
// A missing figure is written as "—", never as 0. A blank landed price on the
// screen means "cannot be worked out"; a zero in a downloaded price list would
// be read as free.
func exportRows(rows []row) [][]string {
	out := make([][]string, 0, len(rows))
	dash := func(p *string) string {
		if p == nil {
			return "—"
		}
		return *p
	}
	unit := func(v, mode string) string {
		if mode == "inr" {
			return "₹" + v
		}
		return v + "%"
	}
	for _, r := range rows {
		out = append(out, []string{
			r.ProductCode, r.ChannelCode, r.NameEn, r.Channel,
			dash(r.BasePrice), dash(r.PackQty),
			unit(r.GradingPct, r.GradingMode),
			unit(r.VendorMargin, r.VendorMarginMode),
			r.PackagingCost, r.LabourCost, r.TransitCost,
			dash(r.FinalLP),
		})
	}
	return out
}
