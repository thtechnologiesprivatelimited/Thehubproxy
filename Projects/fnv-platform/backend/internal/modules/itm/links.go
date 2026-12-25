package itm

// Reviewing and correcting the unit every channel SKU is bought in.
//
// ADR 0007 rev 2 made the purchase unit a property of the mapping, and the
// mapping grid has offered the choice ever since. The quarantine screen — where
// the mapping actually gets done on a busy morning — did not, so it fell back
// to "the item's own unit" every time. On the client's data that is 70 mappings
// out of 72, every one of them kg, which is why an indent counted in pieces
// came out of the purchase list as a weight.
//
// Fixing the screen stops it happening again; it does nothing for the 70
// already recorded. This is the way back: every mapping in one list, filterable
// to the ones nobody ever set, correctable in place.
//
// Correcting a unit is not a relabelling. The demand was converted into the
// item's base unit when it was imported, so the quantity on the buy list is a
// number of kilos; calling it "pieces" without recomputing it would be worse
// than leaving it wrong. So the po_lines are recomputed and the affected days
// rebuilt — but only from TODAY forward. Past days record what was actually
// bought, and rewriting them would change history to match a decision made
// after the fact.

import (
	"encoding/json"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/modules/pur"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
	"github.com/netsphere/fnv-platform/backend/internal/platform/uom"
)

type mappingRow struct {
	LinkID      uuid.UUID `json:"linkId"`
	ItemID      uuid.UUID `json:"itemId"`
	NameEn      string    `json:"nameEn"`
	ProductCode string    `json:"productCode"`
	BaseUOM     string    `json:"baseUom"`
	ItemStatus  string    `json:"itemStatus"`
	Channel     string    `json:"channel"`
	ChannelName string    `json:"channelName"`
	ChannelCode string    `json:"channelCode"`
	// "" means the mapping never had a unit chosen and falls back to BaseUOM.
	PurchaseUOM string  `json:"purchaseUom"`
	PackQty     *string `json:"packQty"`
	// How many order rows are still ahead of us under this code. A mapping with
	// none is worth correcting, but a mapping with demand waiting is urgent —
	// that is a buy line about to be handed to somebody in the wrong unit.
	UpcomingRows int `json:"upcomingRows"`
}

// listMappings returns every channel mapping with the unit it buys in.
func listMappings(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "mapping list failed")
			return
		}
		defer tx.Rollback(r.Context())

		sql := `
			SELECT l.id, i.id, i.name_en, i.product_code, i.base_uom, i.status,
			       c.code, c.name, l.channel_code,
			       COALESCE(l.purchase_uom, ''), trim_scale(l.pack_qty)::text,
			       (SELECT COUNT(*)
			          FROM po_lines pl
			          JOIN pos p     ON p.tenant_id = pl.tenant_id AND p.id = pl.po_id AND p.status = 'active'
			          JOIN indents ind ON ind.tenant_id = pl.tenant_id AND ind.id = p.indent_id
			                          AND ind.status = 'active' AND ind.channel_id = c.id
			         WHERE pl.tenant_id = l.tenant_id AND pl.channel_code = l.channel_code
			           AND ind.fulfilment_date >= CURRENT_DATE)
			FROM item_channel_links l
			JOIN items i    ON i.tenant_id = l.tenant_id AND i.id = l.item_id
			JOIN channels c ON c.tenant_id = l.tenant_id AND c.id = l.channel_id
			WHERE l.tenant_id = current_tenant()`
		var args []any
		if q.Get("unitSet") == "0" {
			// The ones nobody ever chose a unit for — the backlog this exists
			// for. Deliberately NOT "unit != base_uom": a mapping explicitly set
			// to kg on a kg item is a decision somebody made and should not be
			// dredged up as unfinished work.
			sql += ` AND COALESCE(l.purchase_uom, '') = ''`
		}
		if code := q.Get("channel"); code != "" {
			args = append(args, code)
			sql += ` AND c.code = $1`
		}
		sql += ` ORDER BY i.name_en, c.code, l.channel_code`

		rows, err := tx.Query(r.Context(), sql, args...)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "mapping list failed")
			return
		}
		defer rows.Close()
		out := []mappingRow{}
		for rows.Next() {
			var m mappingRow
			// 12 cols / 12 scans.
			if err := rows.Scan(&m.LinkID, &m.ItemID, &m.NameEn, &m.ProductCode, &m.BaseUOM,
				&m.ItemStatus, &m.Channel, &m.ChannelName, &m.ChannelCode,
				&m.PurchaseUOM, &m.PackQty, &m.UpcomingRows); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "mapping list failed")
				return
			}
			out = append(out, m)
		}
		if rows.Err() != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "mapping list failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"mappings": out})
	}
}

// patchLink changes the unit a mapping buys in, and moves the demand with it.
func patchLink(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		itemID, err := uuid.Parse(chi.URLParam(r, "itemID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid item id")
			return
		}
		linkID, err := uuid.Parse(chi.URLParam(r, "linkID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid link id")
			return
		}
		var req struct {
			PurchaseUOM string  `json:"purchaseUom"`
			PackQty     *string `json:"packQty"`
			// What one pack of THIS channel's SKU weighs. Omitted leaves it
			// alone; "" clears it back to the item's own figure.
			NominalPackWeight *string `json:"nominalPackWeight"`
			// How far a pack of THIS channel's SKU may stray from that weight.
			// Blinkit accepts a 400-600 g bottle gourd where Flipkart wants
			// 475-525: same nominal, tolerances four times apart.
			WeightVariancePct *string `json:"weightVariancePct"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			// Say what actually went wrong. This used to report "purchaseUom is
			// required" for ANY decode failure, so sending packQty as a JSON
			// number — which is the obvious thing to do — blamed a field that
			// was present and correct, and no amount of re-sending it helped.
			httpapi.WriteError(w, http.StatusBadRequest,
				"could not read the body: purchaseUom must be a string and packQty a quantity in quotes, e.g. {\"purchaseUom\":\"piece\",\"packQty\":\"3\"}")
			return
		}
		if req.PurchaseUOM != "" && !uom.IsBuyUnit(req.PurchaseUOM) {
			httpapi.WriteError(w, http.StatusBadRequest,
				"purchaseUom must be a weight (kg, gram) or a counted unit (piece, pack, dozen, bunch, crate, tray, box, punnet)")
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "mapping update failed")
			return
		}
		defer tx.Rollback(ctx)

		var channelID uuid.UUID
		var channelCode, baseUOM, wasUOM string
		if err := tx.QueryRow(ctx, `
			SELECT l.channel_id, l.channel_code, i.base_uom, COALESCE(l.purchase_uom, '')
			FROM item_channel_links l
			JOIN items i ON i.tenant_id = l.tenant_id AND i.id = l.item_id
			WHERE l.tenant_id = current_tenant() AND l.id = $1 AND l.item_id = $2`,
			linkID, itemID).Scan(&channelID, &channelCode, &baseUOM, &wasUOM); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "mapping not found")
			return
		}

		// Same rule the quarantine resolve enforces, for the same reason: only
		// the operator knows how many pieces one ordered pack is, and without
		// it the quantity would stay a weight while claiming to be a count.
		buyUOM := req.PurchaseUOM
		if buyUOM == "" {
			buyUOM = baseUOM
		}
		packQty := emptyToNil(req.PackQty)
		if buyUOM != baseUOM && packQty == nil {
			httpapi.WriteError(w, http.StatusBadRequest,
				"buying this in "+buyUOM+" needs the pack size — enter how many "+buyUOM+
					" one ordered unit of "+channelCode+" is")
			return
		}

		// You cannot order a fraction of a countable thing. See packsize.go:
		// 155 g entered here against a piece-counted avocado turned 57 fruit
		// into 8.835, and nothing said a word.
		if packQty != nil {
			if q, err := dec.New(*packQty); err != nil {
				httpapi.WriteError(w, http.StatusBadRequest, "pack size must be a number")
				return
			} else if msg := validatePackSize(&q, buyUOM); msg != "" {
				httpapi.WriteError(w, http.StatusBadRequest, msg)
				return
			}
		}

		var linkUOM *string
		if req.PurchaseUOM != "" {
			linkUOM = &req.PurchaseUOM
		}
		if _, err := tx.Exec(ctx, `
			UPDATE item_channel_links
			SET purchase_uom = $2, pack_qty = $3::numeric,
			    nominal_pack_weight = CASE WHEN $5::boolean
			                               THEN $4::numeric ELSE nominal_pack_weight END,
			    weight_variance_pct = CASE WHEN $7::boolean
			                               THEN $6::numeric ELSE weight_variance_pct END
			WHERE tenant_id = current_tenant() AND id = $1`,
			linkID, linkUOM, packQty,
			emptyToNil(req.NominalPackWeight), req.NominalPackWeight != nil,
			emptyToNil(req.WeightVariancePct), req.WeightVariancePct != nil); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "mapping update failed")
			return
		}

		// Move the demand that is still ahead of us. CURRENT_DATE forward only:
		// a past day records what was actually bought, and rewriting it to match
		// a decision taken afterwards would make the ledger disagree with the
		// khata for no reason anybody could later explain.
		var days []string
		rows, err := tx.Query(ctx, `
			UPDATE po_lines pl SET
				purchase_uom = $3,
				base_qty = CASE WHEN $4::numeric IS NULL THEN pl.base_qty
				                ELSE trim_scale(pl.ordered_qty * $4::numeric) END
			FROM pos p, indents ind
			WHERE pl.tenant_id = current_tenant()
			  AND p.tenant_id = pl.tenant_id AND p.id = pl.po_id AND p.status = 'active'
			  AND ind.tenant_id = pl.tenant_id AND ind.id = p.indent_id AND ind.status = 'active'
			  AND ind.channel_id = $1 AND pl.channel_code = $2
			  AND ind.fulfilment_date >= CURRENT_DATE
			RETURNING ind.fulfilment_date::text`,
			channelID, channelCode, linkUOM, packQty)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "mapping update failed")
			return
		}
		seen := map[string]bool{}
		linesMoved := 0
		for rows.Next() {
			var day string
			if err := rows.Scan(&day); err != nil {
				rows.Close()
				httpapi.WriteError(w, http.StatusInternalServerError, "mapping update failed")
				return
			}
			// One returned row per order line moved; days are the distinct
			// subset of those, and the two are reported separately because
			// "12 lines across 3 days" is what the operator wants to read.
			linesMoved++
			if !seen[day] {
				seen[day] = true
				days = append(days, day)
			}
		}
		rows.Close()
		for _, day := range days {
			if _, _, err := pur.GeneratePlanTx(ctx, tx, day); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "mapping update failed")
				return
			}
		}

		if err := audit.Record(ctx, tx, caller.UserID, "item.channel_link_unit_changed", "item", itemID.String(),
			map[string]any{"purchaseUom": wasUOM},
			map[string]any{"channelCode": channelCode, "purchaseUom": req.PurchaseUOM,
				"packQty": req.PackQty, "daysRebuilt": days}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "mapping update failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "mapping update failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"ok": true, "daysRebuilt": days, "linesMoved": linesMoved,
		})
	}
}
