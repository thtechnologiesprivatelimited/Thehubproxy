// Package itm implements M1: the internal item catalog — bilingual names,
// alias codes, UOM conversions, buffer and wastage percentages, crate
// mapping, catch-weight and plausibility settings, and per-channel links
// with pricing and quality specs (FR-ITM-01..16).
package itm

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/modules/ind"
	"github.com/netsphere/fnv-platform/backend/internal/modules/pur"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
	"github.com/netsphere/fnv-platform/backend/internal/platform/uom"
)

type Item struct {
	ID             uuid.UUID       `json:"id"`
	ProductCode    string          `json:"productCode"`
	NameEn         string          `json:"nameEn"`
	NameHi         string          `json:"nameHi"`
	Category       string          `json:"category"`
	BaseUOM        string          `json:"baseUom"`
	UOMConversions json.RawMessage `json:"uomConversions"`
	// Products bought as one line on the buying list — "Baby Potato" covering
	// the 300 gm and 500 gm packs. Empty means ungrouped, which is most items.
	BuyGroup string `json:"buyGroup"`
	// Nullable since ADR 0007's default buffer: null means "use the tenant's
	// default_buffer_pct", 0 means "this item deliberately gets none".
	BufferPct          *string `json:"bufferPct"`
	WastagePctOverride *string `json:"wastagePctOverride"`
	WastagePctLearned  *string `json:"wastagePctLearned"`
	CrateKg            *string `json:"crateKg"`
	CatchWeight        bool    `json:"catchWeight"`
	NominalPackWeight  *string `json:"nominalPackWeight"`
	WeightVariancePct  *string `json:"weightVariancePct"`
	RateBandMin        *string `json:"rateBandMin"`
	RateBandMax        *string `json:"rateBandMax"`
	MaxEntryQty        *string `json:"maxEntryQty"`
	HSNCode            string  `json:"hsnCode"`
	GstRate            string  `json:"gstRate"`
	Status             string  `json:"status"`
	// FR-IND-05: the importer onboarded this item itself from a code nobody
	// had mapped, so it needs a human to confirm its name, UOM and pricing.
	AutoCreated bool     `json:"autoCreated"`
	Aliases     []string `json:"aliases"`
	// Improvement #1: which channels this item is listed on, and under what
	// SKU. Without it the list gives no clue that two rows are the same
	// produce — the mapping only showed on the item's own page, so duplicates
	// were created and lived on unnoticed, splitting stock and demand.
	Channels []channelMapping `json:"channels"`
}

const itemColumns = `
	i.id, i.product_code, i.name_en, i.name_hi, i.category, i.base_uom,
	i.uom_conversions, i.buy_group, i.buffer_pct::text, i.wastage_pct_override::text,
	i.wastage_pct_learned::text, i.crate_kg::text, i.catch_weight,
	i.nominal_pack_weight::text, i.weight_variance_pct::text,
	i.rate_band_min::text, i.rate_band_max::text, i.max_entry_qty::text, i.hsn_code, i.gst_rate::text, i.status,
	i.auto_created`

func scanItem(row interface{ Scan(...any) error }) (Item, error) {
	var it Item
	err := row.Scan(&it.ID, &it.ProductCode, &it.NameEn, &it.NameHi, &it.Category, &it.BaseUOM,
		&it.UOMConversions, &it.BuyGroup, &it.BufferPct, &it.WastagePctOverride, &it.WastagePctLearned,
		&it.CrateKg, &it.CatchWeight, &it.NominalPackWeight, &it.WeightVariancePct,
		&it.RateBandMin, &it.RateBandMax, &it.MaxEntryQty, &it.HSNCode, &it.GstRate, &it.Status,
		&it.AutoCreated)
	return it, err
}

func Register(reg *httpapi.Registrar, d modules.Deps) {
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/items", Module: rbac.ITM, Need: rbac.Read, Handler: listItems(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/items", Module: rbac.ITM, Need: rbac.Write, Handler: createItem(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPatch, Pattern: "/items/{itemID}", Module: rbac.ITM, Need: rbac.Write, Handler: patchItem(d)})
	// Full, not Write: deleting is irreversible and refuses anything with
	// history, so it is a deliberate act rather than routine editing.
	reg.Handle(httpapi.Route{Method: http.MethodDelete, Pattern: "/items/{itemID}", Module: rbac.ITM, Need: rbac.Full, Handler: deleteItem(d)})
	// Before /items/{itemID} would match it as an id.
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/items/categories", Module: rbac.ITM, Need: rbac.Read, Handler: listCategories(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/items/categories", Module: rbac.ITM, Need: rbac.Write, Handler: createCategory(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/items/bulk-import", Module: rbac.ITM, Need: rbac.Write, Handler: bulkImport(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/items/{itemID}/channel-links", Module: rbac.ITM, Need: rbac.Read, Handler: listLinks(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/items/{itemID}/channel-links", Module: rbac.ITM, Need: rbac.Write, Handler: createLink(d)})
	reg.Handle(httpapi.Route{Method: http.MethodDelete, Pattern: "/items/{itemID}/channel-links/{linkID}", Module: rbac.ITM, Need: rbac.Write, Handler: deleteLink(d)})
	// Every mapping in one list, and the unit it buys in editable in place —
	// the way back from 70 mappings that silently defaulted to kg because the
	// screen they were made on could not ask. See links.go.
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/channel-links", Module: rbac.ITM, Need: rbac.Read, Handler: listMappings(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPatch, Pattern: "/items/{itemID}/channel-links/{linkID}", Module: rbac.ITM, Need: rbac.Write, Handler: patchLink(d)})
	// Full, not Write: a merge retires an item and moves its demand, and it is
	// not reversible from the UI.
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/items/{itemID}/merge-into", Module: rbac.ITM, Need: rbac.Full, Handler: mergeItem(d)})
	// FR-ITM-08 names the conflicting item when a channel CODE collides.
	// Nothing did that for a NAME, and hand-creation is where the next
	// "Green Chilli"/"Chilli Green" is born — especially now that mapping from
	// the item screen is a main path.
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/items/similar", Module: rbac.ITM, Need: rbac.Read, Handler: similarItems(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/items/{itemID}/audit", Module: rbac.ITM, Need: rbac.Read, Handler: itemAudit(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/items/{itemID}/rate-band-suggestion", Module: rbac.ITM, Need: rbac.Read, Handler: rateBandSuggestion(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/items/{itemID}/activity", Module: rbac.ITM, Need: rbac.Read, Handler: itemActivity(d)})
	// Cut & Process recipes (composite baskets). See recipes.go.
	RegisterRecipes(reg, d)
}

// rateBandSuggestion returns the min/max purchase rate and count for the item
// over the trailing 30 days (FR-ITM-16, TC-ITM-14). The admin uses this to
// auto-default rate_band_min/max, which drive the purchase-entry plausibility
// check (FR-PUR-13). min/max are null and count is 0 when there is no history.
func rateBandSuggestion(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		itemID, err := uuid.Parse(chi.URLParam(r, "itemID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid item id")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "rate band suggestion failed")
			return
		}
		defer tx.Rollback(r.Context())

		var min, max *string
		var count int
		if err := tx.QueryRow(r.Context(), `
			SELECT trim_scale(MIN(rate))::text, trim_scale(MAX(rate))::text, COUNT(*)
			FROM stock_ins
			WHERE tenant_id = current_tenant() AND item_id = $1
			  AND fulfilment_date >= CURRENT_DATE - INTERVAL '30 days'`, itemID).
			Scan(&min, &max, &count); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "rate band suggestion failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"min": min, "max": max, "count": count})
	}
}

// itemActivity returns a trailing-N-day movement rollup for one item
// (FR-ITM-11, TC-ITM-09), sourced from the kernel ledger so the numbers match
// the rest of the platform. purchased/packed/dispatched come from
// ledger_entries by ref_type; wastage reuses the wastage_records source behind
// the wastage report (anl); currentStock is the item's total on-hand across all
// stock buckets (NOT windowed). days is clamped to [1, 365], default 30.
func itemActivity(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		itemID, err := uuid.Parse(chi.URLParam(r, "itemID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid item id")
			return
		}
		days := 30
		if v := r.URL.Query().Get("days"); v != "" {
			if n, err := strconv.Atoi(v); err == nil {
				days = n
			}
		}
		if days < 1 {
			days = 1
		}
		if days > 365 {
			days = 365
		}

		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "activity load failed")
			return
		}
		defer tx.Rollback(r.Context())

		// Windowed movement from the ledger. Stock-in posts +qty to {item}/U as
		// ref_type='stock_in'; packing output posts +good to {item}/P as
		// 'packing_output'; dispatch posts -qty from {item}/P as 'dispatch'
		// (so dispatched = Σ|delta|). Filter to this item's stock buckets via
		// split_part(key,'/',1) — the same idiom stk.go uses.
		var purchased, packed, dispatched string
		if err := tx.QueryRow(r.Context(), `
			SELECT
			  trim_scale(COALESCE(SUM(delta) FILTER (WHERE ref_type = 'stock_in'), 0))::text,
			  trim_scale(COALESCE(SUM(delta) FILTER (WHERE ref_type = 'packing_output'), 0))::text,
			  trim_scale(COALESCE(SUM(-delta) FILTER (WHERE ref_type = 'dispatch'), 0))::text
			FROM ledger_entries
			WHERE tenant_id = current_tenant() AND kind = 'stock_item'
			  AND split_part(key, '/', 1) = $1
			  AND ts >= now() - make_interval(days => $2)`,
			itemID.String(), days).Scan(&purchased, &packed, &dispatched); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "activity load failed")
			return
		}

		// Wastage over the window, sourced from wastage_records exactly like the
		// wastage report (anl.go) so this figure matches that report.
		var wastage string
		if err := tx.QueryRow(r.Context(), `
			SELECT trim_scale(COALESCE(SUM(qty), 0))::text
			FROM wastage_records
			WHERE tenant_id = current_tenant() AND item_id = $1
			  AND ts >= now() - make_interval(days => $2) AND qty > 0`,
			itemID, days).Scan(&wastage); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "activity load failed")
			return
		}

		// Current total on-hand: sum of cached balances across the item's stock
		// buckets (U/A/B/P). NOT windowed — this is the live position.
		var currentStock string
		if err := tx.QueryRow(r.Context(), `
			SELECT trim_scale(COALESCE(SUM(cached_balance), 0))::text
			FROM ledger_accounts
			WHERE tenant_id = current_tenant() AND kind = 'stock_item'
			  AND split_part(key, '/', 1) = $1`, itemID.String()).Scan(&currentStock); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "activity load failed")
			return
		}

		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"days":         days,
			"purchased":    purchased,
			"packed":       packed,
			"dispatched":   dispatched,
			"wastage":      wastage,
			"currentStock": currentStock,
		})
	}
}

// itemAudit returns the audit trail for one item (FR-ITM-14): buffer/wastage/
// UOM/crate edits and channel-link additions, newest first, each with the
// acting user, timestamp, and before/after values.
func itemAudit(d modules.Deps) http.HandlerFunc {
	type entry struct {
		ID       uuid.UUID       `json:"id"`
		UserName *string         `json:"userName"`
		Action   string          `json:"action"`
		Before   json.RawMessage `json:"before"`
		After    json.RawMessage `json:"after"`
		Ts       time.Time       `json:"ts"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		itemID := chi.URLParam(r, "itemID")
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "audit load failed")
			return
		}
		defer tx.Rollback(r.Context())
		rows, err := tx.Query(r.Context(), `
			SELECT a.id, u.name, a.action, a.before, a.after, a.ts
			FROM audit_log a
			LEFT JOIN users u ON u.tenant_id = a.tenant_id AND u.id = a.user_id
			WHERE a.tenant_id = current_tenant() AND a.entity = 'item' AND a.entity_id = $1
			ORDER BY a.ts DESC LIMIT 200`, itemID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "audit load failed")
			return
		}
		defer rows.Close()
		out := []entry{}
		for rows.Next() {
			var e entry
			if err := rows.Scan(&e.ID, &e.UserName, &e.Action, &e.Before, &e.After, &e.Ts); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "audit load failed")
				return
			}
			out = append(out, e)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"entries": out})
	}
}

// ParseAliases turns the comma-separated entry field into distinct trimmed
// alias records (FR-ITM-02, A-02).
func ParseAliases(commaSeparated string) []string {
	seen := map[string]bool{}
	var out []string
	for _, a := range strings.Split(commaSeparated, ",") {
		a = strings.TrimSpace(a)
		if a != "" && !seen[strings.ToLower(a)] {
			seen[strings.ToLower(a)] = true
			out = append(out, a)
		}
	}
	return out
}

type itemInput struct {
	ProductCode        string          `json:"productCode"`
	NameEn             string          `json:"nameEn"`
	NameHi             string          `json:"nameHi"`
	Category           string          `json:"category"`
	BaseUOM            string          `json:"baseUom"`
	UOMConversions     json.RawMessage `json:"uomConversions"`
	BufferPct          *string         `json:"bufferPct"`
	WastagePctOverride *string         `json:"wastagePctOverride"`
	CrateKg            *string         `json:"crateKg"`
	CatchWeight        *bool           `json:"catchWeight"`
	NominalPackWeight  *string         `json:"nominalPackWeight"`
	WeightVariancePct  *string         `json:"weightVariancePct"`
	RateBandMin        *string         `json:"rateBandMin"`
	RateBandMax        *string         `json:"rateBandMax"`
	MaxEntryQty        *string         `json:"maxEntryQty"`
	Aliases            string          `json:"aliases"` // comma-separated per the client's convention
	Status             *string         `json:"status"`
	// The channel SKUs this item is sold as, mapped in the same act that
	// creates it. A list rather than a single mapping because one product
	// routinely sells on several marketplaces, and creating it with one and
	// then hunting for the item to add the second is the two-step work this
	// exists to remove. Empty is normal and means exactly what it says: an
	// item nobody has mapped a channel code to yet.
	ChannelLinks []linkInput `json:"channelLinks"`
}

// linkInput is one channel mapping. Shared by POST /items and
// POST /items/{id}/channel-links so that mapping a code at creation and
// mapping it a week later are the same operation — same validation, same
// conflict message, same adoption of the demand the code was holding.
type linkInput struct {
	ChannelID    uuid.UUID `json:"channelId"`
	ChannelCode  string    `json:"channelCode"`
	ChannelName  string    `json:"channelName"`
	ChannelPrice *string   `json:"channelPrice"`
	QualitySpec  string    `json:"qualitySpec"`
	// ADR 0007: how much of PurchaseUOM one ordered unit of this SKU is.
	// Optional — an unset link still resolves through the item's UOM map.
	PackQty *string `json:"packQty"`
	// Which unit this SKU's demand is bought in (ADR 0007 rev 2). Empty means
	// the item's own base unit, the single-unit case.
	PurchaseUOM string `json:"purchaseUom"`
	// What one ordered pack of THIS channel's SKU typically weighs, in kg.
	//
	// The item carries one too, but the marketplaces disagree about the same
	// produce — Blinkit sells an avocado as "1 piece (150-200 g)" where
	// Flipkart says "1.0Units(140-170g)". One figure covering both needs a
	// tolerance wide enough to flag nothing. null falls back to the item's.
	NominalPackWeight *string `json:"nominalPackWeight"`
	// And the tolerance on that weight, per channel for the same reason:
	// bottle gourd is 500 g on both marketplaces, but Blinkit accepts
	// 400-600 g where Flipkart wants 475-525.
	WeightVariancePct *string `json:"weightVariancePct"`
}

type linkResult struct {
	ID          uuid.UUID
	RowsAdopted int
	// The fulfilment days whose purchase plan was rebuilt by adopting this
	// code's quarantined demand — a set, because several days' rows can be
	// waiting on one mapping.
	Days map[string]bool
	// The retired item this code was taken from, empty when nothing moved.
	MovedFrom string
}

// linkError carries the status a refusal deserves, so a caller creating five
// mappings at once reports the third one's conflict with the same words and
// the same 409 it would get mapping that code on its own.
type linkError struct {
	Status int
	Msg    string
}

func (e *linkError) Error() string { return e.Msg }

// addLinkTx maps one channel code to an item inside an existing transaction.
//
// It runs in the caller's transaction on purpose. Creating an item and its
// mappings as separate statements leaves a half-made product behind whenever a
// later code turns out to belong to something else: the item exists, unmapped,
// and the operator is looking at a conflict message about a screen they thought
// had failed. One transaction means the refusal leaves nothing at all.
func addLinkTx(ctx context.Context, tx pgx.Tx, itemID uuid.UUID, in linkInput, callerID uuid.UUID) (linkResult, error) {
	if in.ChannelID == uuid.Nil || in.ChannelCode == "" {
		return linkResult{}, &linkError{http.StatusBadRequest, "channelId and channelCode are required"}
	}
	if in.PurchaseUOM != "" && !uom.IsBuyUnit(in.PurchaseUOM) {
		return linkResult{}, &linkError{http.StatusBadRequest,
			"purchaseUom must be a weight (kg, gram) or a counted unit (piece, pack, dozen, bunch, crate, tray, box, punnet)"}
	}
	var linkUOM *string
	if in.PurchaseUOM != "" {
		linkUOM = &in.PurchaseUOM
	}

	// Buying in a unit that is not the item's own REQUIRES the pack size,
	// because only a person knows how many pieces one ordered pack holds. The
	// item's conversion map is denominated in its base unit and cannot answer
	// it, so without this the imported quantity is converted into kilos and
	// then LABELLED "piece" — a buy line whose number means neither unit.
	//
	// Quarantine's resolve and the buying-units screen have both refused this
	// since the unit control was added. This is the third door into the same
	// mapping: the item screen and the create-item form, which let it through
	// silently.
	if in.PurchaseUOM != "" {
		var baseUOM string
		if err := tx.QueryRow(ctx, `
			SELECT base_uom FROM items WHERE tenant_id = current_tenant() AND id = $1`,
			itemID).Scan(&baseUOM); err != nil {
			return linkResult{}, err
		}
		if !strings.EqualFold(in.PurchaseUOM, baseUOM) && emptyToNil(in.PackQty) == nil {
			return linkResult{}, &linkError{http.StatusBadRequest,
				"buying " + in.ChannelCode + " in " + in.PurchaseUOM + " needs the pack size — " +
					"enter how many " + in.PurchaseUOM + " one ordered unit of it is"}
		}
	}

	// ON CONFLICT DO NOTHING keeps the transaction healthy so the conflicting
	// item can be looked up and named in the error.
	linkID := uuid.New()
	tag, err := tx.Exec(ctx, `
		INSERT INTO item_channel_links (tenant_id, id, item_id, channel_id, channel_code, channel_name,
			channel_price, quality_spec, pack_qty, purchase_uom, nominal_pack_weight, weight_variance_pct)
		VALUES (current_tenant(), $1, $2, $3, $4, $5, $6::numeric, $7, $8::numeric, $9, $10::numeric, $11::numeric)
		ON CONFLICT (tenant_id, channel_id, channel_code) DO NOTHING`,
		// emptyToNil on every numeric: the form sends "" for an untouched
		// optional field, and ''::numeric is a hard error, not a NULL. A
		// channel link added without a price 500'd for exactly this reason.
		//
		// The last two were accepted by linkInput and then not written at all,
		// so a per-channel pack weight set while MAPPING a code was silently
		// dropped and only stuck if you re-opened the link and saved again.
		linkID, itemID, in.ChannelID, in.ChannelCode, in.ChannelName,
		emptyToNil(in.ChannelPrice), in.QualitySpec, emptyToNil(in.PackQty), linkUOM,
		emptyToNil(in.NominalPackWeight), emptyToNil(in.WeightVariancePct))
	if err != nil {
		return linkResult{}, err
	}
	movedFrom := ""
	if tag.RowsAffected() == 0 {
		// Something holds the code. A DEACTIVATED holder gives it up — it is
		// out of every picker and can no longer receive demand, so keeping the
		// code only strands the orders that arrive under it. A live holder
		// keeps it, and the error names which item to unmap it from. The
		// reasoning is in ind/relink.go.
		rl, cerr := ind.ClaimChannelCode(ctx, tx, in.ChannelID, in.ChannelCode, itemID,
			linkUOM, emptyToNil(in.PackQty), callerID)
		var held *ind.CodeHeldError
		switch {
		case errors.As(cerr, &held):
			return linkResult{}, &linkError{http.StatusConflict, held.Error()}
		case cerr != nil:
			return linkResult{}, cerr
		}
		movedFrom = rl.MovedFrom
	}
	// Mapping a code here is the same decision as resolving it in quarantine,
	// so it has to have the same effect. Without this the demand that code has
	// been holding stays quarantined and never reaches the buy list, while the
	// screen shows a mapping that looks complete — exactly the silent shortfall
	// the buy-list banner exists to catch.
	adopted, err := ind.AdoptQuarantinedDemand(ctx, tx, in.ChannelID, in.ChannelCode,
		itemID, in.PurchaseUOM, emptyToNil(in.PackQty), callerID)
	if err != nil {
		return linkResult{}, err
	}
	if err := audit.Record(ctx, tx, callerID, "item.channel_link_added", "item", itemID.String(),
		nil, map[string]any{"channelId": in.ChannelID, "channelCode": in.ChannelCode,
			"purchaseUom": in.PurchaseUOM, "rowsAdopted": adopted.Rows}); err != nil {
		return linkResult{}, err
	}
	return linkResult{ID: linkID, RowsAdopted: adopted.Rows, Days: adopted.Days, MovedFrom: movedFrom}, nil
}

// writeLinkError reports a refusal from addLinkTx with the status it chose,
// falling back to 500 for the genuinely unexpected.
func writeLinkError(w http.ResponseWriter, err error, fallback string) {
	var le *linkError
	if errors.As(err, &le) {
		httpapi.WriteError(w, le.Status, le.Msg)
		return
	}
	httpapi.WriteError(w, http.StatusInternalServerError, fallback)
}

func createItem(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req itemInput
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.ProductCode == "" || req.NameEn == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "productCode and nameEn are required")
			return
		}
		if req.Category == "" {
			req.Category = "Vegetable"
		}
		if req.BaseUOM == "" {
			req.BaseUOM = "kg"
		}
		if len(req.UOMConversions) == 0 {
			req.UOMConversions = json.RawMessage(`{}`)
		}
		// The admin form sends "" for untouched optional numeric fields; store
		// them as NULL instead of erroring on ''::numeric.
		req.CrateKg = emptyToNil(req.CrateKg)
		req.WastagePctOverride = emptyToNil(req.WastagePctOverride)
		req.NominalPackWeight = emptyToNil(req.NominalPackWeight)
		req.WeightVariancePct = emptyToNil(req.WeightVariancePct)
		req.RateBandMin = emptyToNil(req.RateBandMin)
		req.RateBandMax = emptyToNil(req.RateBandMax)
		req.MaxEntryQty = emptyToNil(req.MaxEntryQty)
		req.UOMConversions, req.CrateKg = reconcileCrate(req.UOMConversions, req.CrateKg)
		// Left blank means "whatever the tenant's default is", not "zero" — an
		// item created today should inherit the buy-extra rule, not opt out of
		// it silently (FR-ITM-05 + FR-TEN-04 default_buffer_pct).
		buffer := emptyToNil(req.BufferPct)

		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "item create failed")
			return
		}
		defer tx.Rollback(r.Context())

		// Fold to the spelling already in use, so the form cannot fork "fruit"
		// away from "Fruit". Two categories differing only in case show up as
		// two entries in every filter and cannot be merged back afterwards.
		if known, err := KnownCategories(r.Context(), tx); err == nil {
			if canonical, ok := known[strings.ToLower(req.Category)]; ok {
				req.Category = canonical
			}
		}

		id := uuid.New()
		_, err = tx.Exec(r.Context(), `
			INSERT INTO items (tenant_id, id, product_code, name_en, name_hi, category, base_uom,
				uom_conversions, buffer_pct, wastage_pct_override, crate_kg, catch_weight,
				nominal_pack_weight, weight_variance_pct, rate_band_min, rate_band_max, max_entry_qty)
			VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8::numeric, $9::numeric,
				$10::numeric, COALESCE($11, FALSE), $12::numeric, $13::numeric, $14::numeric, $15::numeric, $16::numeric)`,
			id, req.ProductCode, req.NameEn, req.NameHi, req.Category, req.BaseUOM,
			req.UOMConversions, buffer, req.WastagePctOverride, req.CrateKg, req.CatchWeight,
			req.NominalPackWeight, req.WeightVariancePct, req.RateBandMin, req.RateBandMax, req.MaxEntryQty)
		if err != nil {
			if isUniqueViolation(err) {
				httpapi.WriteError(w, http.StatusConflict, "an item with product code "+req.ProductCode+" already exists")
				return
			}
			httpapi.WriteError(w, http.StatusBadRequest, "item create failed; check numeric fields")
			return
		}
		// Same invariant as the patch path — an item must not be born with catch
		// weight on and no tolerance, or its very first packing run cries wolf.
		if msg, err := checkCatchWeightTolerance(r.Context(), tx, id); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "item create failed")
			return
		} else if msg != "" {
			httpapi.WriteError(w, http.StatusBadRequest, msg)
			return
		}

		for _, alias := range ParseAliases(req.Aliases) {
			if _, err := tx.Exec(r.Context(), `
				INSERT INTO item_aliases (tenant_id, id, item_id, alias)
				VALUES (current_tenant(), $1, $2, $3)`,
				uuid.New(), id, alias); err != nil {
				if isUniqueViolation(err) {
					httpapi.WriteError(w, http.StatusConflict, "alias "+alias+" already belongs to another item")
					return
				}
				httpapi.WriteError(w, http.StatusInternalServerError, "item create failed")
				return
			}
		}
		// The mappings ride in the same transaction as the item. If the third
		// code turns out to belong to another product the whole create is
		// refused, rather than leaving an unmapped item behind for the operator
		// to find later and wonder about.
		caller, _ := httpapi.IdentityFromContext(r.Context())
		links := make([]uuid.UUID, 0, len(req.ChannelLinks))
		seen := make(map[string]bool, len(req.ChannelLinks))
		adoptedRows := 0
		for _, in := range req.ChannelLinks {
			// A blank row is what an untouched "add another channel" line sends;
			// it means the operator did not fill it in, not that they meant to
			// map nothing.
			if in.ChannelID == uuid.Nil && strings.TrimSpace(in.ChannelCode) == "" {
				continue
			}
			in.ChannelCode = strings.TrimSpace(in.ChannelCode)
			if strings.TrimSpace(in.ChannelName) == "" {
				in.ChannelName = req.NameEn
			}
			// The same code twice in one request is a typo on the form. Caught
			// here because otherwise the second insert conflicts with the first
			// and the error names the item currently being created as the
			// culprit — sending the operator to look for a product that does
			// not exist yet.
			key := in.ChannelID.String() + "\x00" + strings.ToLower(in.ChannelCode)
			if seen[key] {
				httpapi.WriteError(w, http.StatusConflict,
					"channel code "+in.ChannelCode+" is listed twice on this form")
				return
			}
			seen[key] = true
			res, err := addLinkTx(r.Context(), tx, id, in, caller.UserID)
			if err != nil {
				writeLinkError(w, err, "item create failed")
				return
			}
			links = append(links, res.ID)
			adoptedRows += res.RowsAdopted
		}

		if err := tx.Commit(r.Context()); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "item create failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{
			"id": id, "linkIds": links, "rowsAdopted": adoptedRows,
		})
	}
}

func listItems(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "item list failed")
			return
		}
		defer tx.Rollback(r.Context())

		sql := `SELECT ` + itemColumns + ` FROM items i`
		var args []any
		where := []string{`i.tenant_id = current_tenant()`}

		// Activity window for the vendor/period filter (FR-ITM-10), default 30d.
		days := 30
		if dd := q.Get("days"); dd != "" {
			if n, e := strconv.Atoi(dd); e == nil && n > 0 && n <= 365 {
				days = n
			}
		}

		// Channel filter (FR-ITM-09): only items linked to the channel.
		if ch := q.Get("channel"); ch != "" {
			args = append(args, ch)
			where = append(where, `EXISTS (
				SELECT 1 FROM item_channel_links l
				JOIN channels c ON c.tenant_id = l.tenant_id AND c.id = l.channel_id
				WHERE l.tenant_id = i.tenant_id AND l.item_id = i.id AND c.code = $1 AND l.status = 'active')`)
		}
		// Vendor filter (FR-ITM-10): items purchased from this vendor in the
		// trailing 30 days (a stock-in links vendor -> item with a date).
		if v := q.Get("vendor"); v != "" {
			if _, err := uuid.Parse(v); err == nil {
				args = append(args, v)
				vIdx := itoa(len(args))
				args = append(args, days)
				where = append(where, `EXISTS (
					SELECT 1 FROM stock_ins s
					WHERE s.tenant_id = i.tenant_id AND s.item_id = i.id
					  AND s.vendor_id = $`+vIdx+`::uuid
					  AND s.fulfilment_date >= CURRENT_DATE - make_interval(days => $`+itoa(len(args))+`))`)
			}
		}
		// Improvement #3: items this vendor is ASSIGNED to supply, curated in
		// Items > Suppliers. Deliberately NOT the `vendor` filter above, which
		// asks a different question — what they have sold us lately. The buy
		// screen needs the assignment, so a vendor and an item can never be
		// paired unless somebody said they go together.
		//
		// A vendor with no assignments at all falls through to every item, for
		// the same reason the vendor list falls back: a new vendor with an empty
		// item list cannot be bought from, which stops the mandi run dead.
		if v := q.Get("suppliedBy"); v != "" {
			if _, err := uuid.Parse(v); err == nil {
				args = append(args, v)
				n := itoa(len(args))
				where = append(where, `(EXISTS (
					SELECT 1 FROM item_vendors iv
					WHERE iv.tenant_id = i.tenant_id AND iv.item_id = i.id
					  AND iv.vendor_id = $`+n+`::uuid)
				  OR NOT EXISTS (
					SELECT 1 FROM item_vendors iv2
					WHERE iv2.tenant_id = i.tenant_id AND iv2.vendor_id = $`+n+`::uuid))`)
			} else {
				httpapi.WriteError(w, http.StatusBadRequest, "suppliedBy must be a uuid")
				return
			}
		}
		// Search across names, product code, and aliases (FR-ITM-02).
		if s := q.Get("q"); s != "" {
			args = append(args, "%"+strings.ToLower(s)+"%")
			n := len(args)
			where = append(where, `(lower(i.name_en) LIKE $`+itoa(n)+
				` OR lower(i.name_hi) LIKE $`+itoa(n)+
				` OR lower(i.product_code) LIKE $`+itoa(n)+
				` OR EXISTS (SELECT 1 FROM item_aliases a WHERE a.tenant_id = i.tenant_id AND a.item_id = i.id AND lower(a.alias) LIKE $`+itoa(n)+`))`)
		}
		if q.Get("includeInactive") != "1" {
			where = append(where, `i.status = 'active'`)
		}
		if len(where) > 0 {
			sql += " WHERE " + strings.Join(where, " AND ")
		}
		sql += " ORDER BY i.name_en LIMIT 200"

		rows, err := tx.Query(r.Context(), sql, args...)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "item list failed")
			return
		}
		defer rows.Close()
		items := []Item{}
		ids := []uuid.UUID{}
		for rows.Next() {
			it, err := scanItem(rows)
			if err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "item list failed")
				return
			}
			it.Aliases = []string{}
			it.Channels = []channelMapping{}
			items = append(items, it)
			ids = append(ids, it.ID)
		}
		rows.Close()

		if len(ids) > 0 {
			aliasRows, err := tx.Query(r.Context(),
				`SELECT item_id, alias FROM item_aliases WHERE tenant_id = current_tenant() AND item_id = ANY($1)`, ids)
			if err == nil {
				byItem := map[uuid.UUID][]string{}
				for aliasRows.Next() {
					var itemID uuid.UUID
					var alias string
					if aliasRows.Scan(&itemID, &alias) == nil {
						byItem[itemID] = append(byItem[itemID], alias)
					}
				}
				aliasRows.Close()
				for i := range items {
					if a, ok := byItem[items[i].ID]; ok {
						items[i].Aliases = a
					}
				}
			}
		}
		if len(ids) > 0 {
			linkRows, err := tx.Query(r.Context(), `
				SELECT l.item_id, c.code, l.channel_code, l.channel_name
				FROM item_channel_links l
				JOIN channels c ON c.tenant_id = l.tenant_id AND c.id = l.channel_id
				WHERE l.tenant_id = current_tenant() AND l.item_id = ANY($1)
				  AND l.status = 'active'
				ORDER BY c.code, l.channel_code`, ids)
			if err == nil {
				byItem := map[uuid.UUID][]channelMapping{}
				for linkRows.Next() {
					var itemID uuid.UUID
					var m channelMapping
					if linkRows.Scan(&itemID, &m.Channel, &m.ChannelCode, &m.ChannelName) == nil {
						byItem[itemID] = append(byItem[itemID], m)
					}
				}
				linkRows.Close()
				for i := range items {
					if c, ok := byItem[items[i].ID]; ok {
						items[i].Channels = c
					}
				}
			}
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"items": items})
	}
}

// channelMapping is one channel listing of an item, for the list view.
type channelMapping struct {
	Channel     string `json:"channel"`
	ChannelCode string `json:"channelCode"`
	ChannelName string `json:"channelName"`
}

// patchItem updates editable fields; changes to buffer %, wastage override,
// UOM conversions, and crate mapping are audit-logged with old and new values
// (FR-ITM-14).
func patchItem(d modules.Deps) http.HandlerFunc {
	audited := map[string]string{
		"bufferPct":          "buffer_pct",
		"wastagePctOverride": "wastage_pct_override",
		"uomConversions":     "uom_conversions",
		"crateKg":            "crate_kg",
		// Audited: regrouping changes what the buying list tells someone to
		// buy, and a wrong merge is only visible after the buying is done.
		"buyGroup": "buy_group",
	}
	updatable := map[string]string{
		// productCode is editable: it is a human label with a uniqueness rule,
		// not an identity — everything references the item by id, so renaming
		// it moves nothing. baseUom deliberately is NOT here: it anchors every
		// stored quantity, and flipping an item from kg to piece would
		// reinterpret its whole ledger, khata and report history without a
		// single number changing. A wrong base unit is repaired with a new item
		// and a merge.
		"productCode": "product_code",
		"nameEn":      "name_en", "nameHi": "name_hi", "category": "category",
		"status": "status", "nominalPackWeight": "nominal_pack_weight",
		"weightVariancePct": "weight_variance_pct", "rateBandMin": "rate_band_min",
		"rateBandMax": "rate_band_max", "maxEntryQty": "max_entry_qty",
		"catchWeight": "catch_weight",
		"hsnCode":     "hsn_code", "gstRate": "gst_rate",
	}
	for k, v := range audited {
		updatable[k] = v
	}

	return func(w http.ResponseWriter, r *http.Request) {
		itemID, err := uuid.Parse(chi.URLParam(r, "itemID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid item id")
			return
		}
		var patch map[string]json.RawMessage
		if err := json.NewDecoder(r.Body).Decode(&patch); err != nil || len(patch) == 0 {
			httpapi.WriteError(w, http.StatusBadRequest, "empty patch")
			return
		}
		// Handled separately from the generic column loop: retiring an item has
		// to move its marketplace codes to the successor, not just flip a flag.
		var successor *uuid.UUID
		if raw, ok := patch["replacedByItemId"]; ok {
			delete(patch, "replacedByItemId")
			if err := json.Unmarshal(raw, &successor); err != nil {
				httpapi.WriteError(w, http.StatusBadRequest, "replacedByItemId must be an item id or null")
				return
			}
		}
		// Aliases live in item_aliases (not an items column), so handle them
		// apart from the generic column loop: the field carries the full list
		// as a comma-separated string and replaces the item's aliases wholesale.
		var aliases *[]string
		if raw, ok := patch["aliases"]; ok {
			delete(patch, "aliases")
			var s string
			if err := json.Unmarshal(raw, &s); err != nil {
				httpapi.WriteError(w, http.StatusBadRequest, "aliases must be a comma-separated string")
				return
			}
			list := []string{}
			seen := map[string]bool{}
			for _, a := range strings.Split(s, ",") {
				t := strings.TrimSpace(a)
				if t != "" && !seen[strings.ToLower(t)] {
					seen[strings.ToLower(t)] = true
					list = append(list, t)
				}
			}
			aliases = &list
		}
		// The base unit is handled apart from the generic column loop because it
		// is the one field whose legality depends on the item's history. See
		// baseunit.go: free to correct while nothing is denominated in it,
		// refused the moment anything is.
		var newBaseUOM *string
		if raw, ok := patch["baseUom"]; ok {
			delete(patch, "baseUom")
			var s string
			if err := json.Unmarshal(raw, &s); err != nil {
				httpapi.WriteError(w, http.StatusBadRequest, "baseUom must be a unit name")
				return
			}
			s = strings.TrimSpace(s)
			if s == "" {
				httpapi.WriteError(w, http.StatusBadRequest, "baseUom cannot be empty")
				return
			}
			newBaseUOM = &s
		}
		if len(patch) == 0 && successor == nil && aliases == nil && newBaseUOM == nil {
			httpapi.WriteError(w, http.StatusBadRequest, "empty patch")
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "item update failed")
			return
		}
		defer tx.Rollback(r.Context())

		before, err := scanItem(tx.QueryRow(r.Context(),
			`SELECT `+itemColumns+` FROM items i WHERE i.tenant_id = current_tenant() AND i.id = $1`, itemID))
		if err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "item not found")
			return
		}

		var sets []string
		var args []any
		needsAudit := false

		// Changing what every stored quantity is counted in is always worth an
		// audit entry, and is only allowed while nothing is counted in it yet.
		if newBaseUOM != nil && *newBaseUOM != before.BaseUOM {
			locked, err := baseUnitLockedBy(r.Context(), tx, itemID)
			if err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "item update failed")
				return
			}
			if locked != "" {
				httpapi.WriteError(w, http.StatusConflict, lockedReason(locked))
				return
			}
			needsAudit = true
			args = append(args, *newBaseUOM)
			sets = append(sets, "base_uom = $"+itoa(len(args)))
		}

		for field, raw := range patch {
			col, ok := updatable[field]
			if !ok {
				httpapi.WriteError(w, http.StatusBadRequest, "field "+field+" is not editable")
				return
			}
			if _, isAudited := audited[field]; isAudited {
				needsAudit = true
			}
			var val any
			if err := json.Unmarshal(raw, &val); err != nil {
				httpapi.WriteError(w, http.StatusBadRequest, "invalid value for "+field)
				return
			}
			if field == "category" {
				// Same folding as item creation and the bulk importer: a
				// category typed as "fruit" must resolve to the stored "Fruit",
				// not become a second one that every filter then lists twice.
				if name, ok := val.(string); ok {
					if known, err := KnownCategories(r.Context(), tx); err == nil {
						if canonical, ok := known[strings.ToLower(name)]; ok {
							val = canonical
						}
					}
				}
			}
			if field == "uomConversions" {
				val = string(raw)
			} else if s, ok := val.(string); ok && s == "" && castFor(field) == "::numeric" {
				// Clearing a numeric field stores NULL, never an ''::numeric
				// cast error. For bufferPct that specifically means "go back to
				// the tenant default"; pinning 0 here would make the field
				// impossible to un-set.
				val = nil
			}
			args = append(args, val)
			sets = append(sets, col+" = $"+itoa(len(args))+castFor(field))
		}
		// uom_conversions is the source of truth for crate; keep the derived
		// crate_kg column in lockstep (unless the caller set crateKg directly)
		// so purchase-list rounding and the list view never diverge from it.
		if convRaw, ok := patch["uomConversions"]; ok {
			if _, direct := patch["crateKg"]; !direct {
				conv := map[string]json.Number{}
				if err := json.Unmarshal(convRaw, &conv); err == nil {
					var crate any
					if c, ok := conv["crate"]; ok {
						crate = c.String()
					}
					args = append(args, crate)
					sets = append(sets, "crate_kg = $"+itoa(len(args))+"::numeric")
				}
			}
		}
		if len(sets) > 0 {
			args = append(args, itemID)
			if _, err := tx.Exec(r.Context(),
				`UPDATE items SET `+strings.Join(sets, ", ")+`, updated_at = now() WHERE tenant_id = current_tenant() AND id = $`+itoa(len(args)),
				args...); err != nil {
				// A renamed product code can collide with another item's. That
				// is a 409 naming the clash, not a bewildering "check numeric
				// fields" on a field that holds no numbers.
				if isUniqueViolation(err) {
					httpapi.WriteError(w, http.StatusConflict,
						"another item already uses that product code")
					return
				}
				httpapi.WriteError(w, http.StatusBadRequest, "item update failed; check numeric fields")
				return
			}
			// Checked after the write, on the row as it now stands: catch weight
			// and its tolerance can arrive in separate requests, so only the
			// final state can be judged. Still inside the transaction, so a
			// refusal rolls the patch back rather than half-applying it.
			if msg, err := checkCatchWeightTolerance(r.Context(), tx, itemID); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "item update failed")
				return
			} else if msg != "" {
				httpapi.WriteError(w, http.StatusBadRequest, msg)
				return
			}
		}

		// Replace the item's aliases when the caller sent the field (delete +
		// re-insert the whole list). Aliases are unique per tenant, so a clash
		// with another item surfaces as a clear 400 rather than a 500.
		if aliases != nil {
			if _, err := tx.Exec(r.Context(),
				`DELETE FROM item_aliases WHERE tenant_id = current_tenant() AND item_id = $1`, itemID); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "item update failed")
				return
			}
			for _, a := range *aliases {
				if _, err := tx.Exec(r.Context(),
					`INSERT INTO item_aliases (tenant_id, id, item_id, alias) VALUES (current_tenant(), $1, $2, $3)`,
					uuid.New(), itemID, a); err != nil {
					httpapi.WriteError(w, http.StatusBadRequest,
						"could not save alias \""+a+"\" — it may already be used by another item")
					return
				}
			}
		}

		// Carry the codes across. Done after the status change so the successor
		// check sees the final state, and inside the same transaction so an
		// item can never be left retired with its codes stranded on it.
		movedLinks, movedAliases := int64(0), int64(0)
		if successor != nil {
			if why, err := successorOK(r.Context(), tx, itemID, *successor); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "item update failed")
				return
			} else if why != "" {
				httpapi.WriteError(w, http.StatusBadRequest, why)
				return
			}
			var err error
			movedLinks, movedAliases, err = moveCodesTo(r.Context(), tx, itemID, *successor)
			if err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "moving the item's codes failed")
				return
			}
			if err := audit.Record(r.Context(), tx, caller.UserID, "item.replaced", "item", itemID.String(),
				map[string]any{"id": itemID}, map[string]any{
					"replacedBy": *successor, "linksMoved": movedLinks, "aliasesMoved": movedAliases,
				}); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "item update failed")
				return
			}
		}

		if needsAudit {
			after, err := scanItem(tx.QueryRow(r.Context(),
				`SELECT `+itemColumns+` FROM items i WHERE i.id = $1`, itemID))
			if err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "item update failed")
				return
			}
			if err := audit.Record(r.Context(), tx, caller.UserID, "item.updated", "item", itemID.String(), before, after); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "item update failed")
				return
			}
		}
		if err := tx.Commit(r.Context()); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "item update failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}

type link struct {
	ID           uuid.UUID `json:"id"`
	ChannelID    uuid.UUID `json:"channelId"`
	ChannelCode  string    `json:"channelCode"`
	ChannelName  string    `json:"channelName"`
	ChannelPrice *string   `json:"channelPrice"`
	QualitySpec  string    `json:"qualitySpec"`
	Status       string    `json:"status"`
	// ADR 0007: one ordered unit of this SKU expressed in the item's base UOM.
	// null means the link has not been pinned down and still resolves through
	// the item's UOM map.
	PackQty *string `json:"packQty"`
	// ADR 0007 rev 2: which unit this channel's demand is BOUGHT in. Empty
	// means the item's own base unit.
	//
	// It was stored but never returned, so the screen that lists an item's
	// mappings could not show which unit each channel buys in — the one fact
	// rev 2 exists to record. A unit chosen wrongly at mapping time was
	// invisible afterwards and could only be found in the database.
	PurchaseUOM string `json:"purchaseUom"`
	// What one ordered pack of THIS channel's SKU typically weighs, in kg.
	//
	// The item carries one of these too, but the marketplaces disagree about
	// the same produce — Blinkit sells an avocado as "1 piece (150-200 g)"
	// where Flipkart says "1.0Units(140-170g)". A single figure covering both
	// needs a tolerance wide enough to flag nothing, which is a check in name
	// only. null falls back to the item's own.
	NominalPackWeight *string `json:"nominalPackWeight"`
	// And the tolerance on that weight, for the same reason. Bottle gourd is
	// 500 g on both marketplaces, but Blinkit will take 400-600 where Flipkart
	// wants 475-525 — one item-level tolerance either never fires or fires on
	// every legitimate pack. null falls back to the item's own.
	WeightVariancePct *string `json:"weightVariancePct"`
}

func listLinks(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		itemID, err := uuid.Parse(chi.URLParam(r, "itemID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid item id")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "link list failed")
			return
		}
		defer tx.Rollback(r.Context())
		rows, err := tx.Query(r.Context(), `
			SELECT id, channel_id, channel_code, channel_name, channel_price::text, quality_spec, status,
			       trim_scale(pack_qty)::text, COALESCE(purchase_uom, ''),
			       trim_scale(nominal_pack_weight)::text, trim_scale(weight_variance_pct)::text
			FROM item_channel_links WHERE tenant_id = current_tenant() AND item_id = $1 ORDER BY created_at`, itemID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "link list failed")
			return
		}
		defer rows.Close()
		links := []link{}
		for rows.Next() {
			var l link
			// 11 columns selected, 11 Scan targets — keep in lockstep.
			if err := rows.Scan(&l.ID, &l.ChannelID, &l.ChannelCode, &l.ChannelName, &l.ChannelPrice,
				&l.QualitySpec, &l.Status, &l.PackQty, &l.PurchaseUOM, &l.NominalPackWeight,
				&l.WeightVariancePct); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "link list failed")
				return
			}
			links = append(links, l)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"links": links})
	}
}

// createLink enforces FR-ITM-08: a channel code already mapped to a different
// item is rejected with an error naming the conflicting item.
// deleteLink unmaps a channel code from an item.
//
// A marketplace code is unique per channel, so a code mapped to the wrong item
// blocks the right one with a 409 and there was no way out of it — the only
// remedy was editing the database by hand. Marketplaces do retire and re-issue
// codes, and a mis-mapped code silently routes a real order to the wrong
// produce, so unmapping has to be a supported operation.
//
// Deleting the link never touches history: rows already imported keep their
// resolved item_id, because they store the item, not the code.
// unmapCodeEffects undoes a channel mapping's downstream effects, so removing a
// code behaves identically wherever it is done — the item screen's Unmap and
// the Cut & Process recipe edit. The ordered lines that (item, code, channel)
// produced are removed, its resolved quarantine rows reopen (the code is
// unmapped again and asks for a fresh decision), and every day those lines
// touched has its buy plan rebuilt so the removed demand cannot linger on the
// purchase list. Returns counts for the audit trail.
func unmapCodeEffects(ctx context.Context, tx pgx.Tx, itemID uuid.UUID, channelCode string, channelID uuid.UUID) (demandRemoved, codesReopened int64, daysRebuilt int, err error) {
	days := map[string]bool{}
	drows, err := tx.Query(ctx, `
		SELECT DISTINCT i.fulfilment_date::text
		FROM po_lines pl
		JOIN pos p ON p.tenant_id = pl.tenant_id AND p.id = pl.po_id
		JOIN indents i ON i.tenant_id = p.tenant_id AND i.id = p.indent_id
		WHERE pl.tenant_id = current_tenant() AND pl.item_id = $1
		  AND pl.channel_code = $2 AND i.channel_id = $3`, itemID, channelCode, channelID)
	if err != nil {
		return 0, 0, 0, err
	}
	for drows.Next() {
		var day string
		if scanErr := drows.Scan(&day); scanErr != nil {
			drows.Close()
			return 0, 0, 0, scanErr
		}
		days[day] = true
	}
	drows.Close()
	if err := drows.Err(); err != nil {
		return 0, 0, 0, err
	}

	tag, err := tx.Exec(ctx, `
		DELETE FROM po_lines pl
		USING pos p, indents i
		WHERE pl.tenant_id = current_tenant() AND p.tenant_id = pl.tenant_id AND p.id = pl.po_id
		  AND i.tenant_id = p.tenant_id AND i.id = p.indent_id
		  AND pl.item_id = $1 AND pl.channel_code = $2 AND i.channel_id = $3`,
		itemID, channelCode, channelID)
	if err != nil {
		return 0, 0, 0, err
	}
	demandRemoved = tag.RowsAffected()

	tag, err = tx.Exec(ctx, `
		UPDATE quarantine_rows q
		SET status = 'open', resolved_item_id = NULL, resolved_by = NULL, resolved_at = NULL
		FROM indents i
		WHERE q.tenant_id = current_tenant() AND i.tenant_id = q.tenant_id AND i.id = q.indent_id
		  AND q.resolved_item_id = $1 AND q.channel_code = $2 AND i.channel_id = $3`,
		itemID, channelCode, channelID)
	if err != nil {
		return 0, 0, 0, err
	}
	codesReopened = tag.RowsAffected()

	for day := range days {
		if _, _, err := pur.GeneratePlanTx(ctx, tx, day); err != nil {
			return 0, 0, 0, err
		}
	}
	return demandRemoved, codesReopened, len(days), nil
}

func deleteLink(d modules.Deps) http.HandlerFunc {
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
		caller, _ := httpapi.IdentityFromContext(r.Context())
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "link delete failed")
			return
		}
		defer tx.Rollback(r.Context())

		var channelCode string
		var channelID uuid.UUID
		err = tx.QueryRow(r.Context(), `
			DELETE FROM item_channel_links
			WHERE tenant_id = current_tenant() AND id = $1 AND item_id = $2
			RETURNING channel_code, channel_id`, linkID, itemID).Scan(&channelCode, &channelID)
		if errors.Is(err, pgx.ErrNoRows) {
			httpapi.WriteError(w, http.StatusNotFound, "link not found on this item")
			return
		}
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "link delete failed")
			return
		}
		// Improvement #2: removing the mapping has to UNDO it, not just forget
		// it. Deleting the link alone left this channel's demand still attached
		// to the item and its quarantine rows still marked resolved — so the
		// wrong mapping kept its effects and the item could not even be deleted
		// afterwards. That is the "no recovery path" the review reported.
		//
		// The demand goes back where it came from: the ordered lines this code
		// produced are removed and its quarantine rows reopen, so the code is
		// unmapped again and asks for a decision on the next look.
		demandRemoved, codesReopened, daysRebuilt, err := unmapCodeEffects(r.Context(), tx, itemID, channelCode, channelID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "link delete failed")
			return
		}

		if err := audit.Record(r.Context(), tx, caller.UserID, "item.channel_link_removed", "item", itemID.String(),
			map[string]any{"channelCode": channelCode},
			map[string]any{"demandRemoved": demandRemoved, "codesReopened": codesReopened}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "link delete failed")
			return
		}
		if err := tx.Commit(r.Context()); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "link delete failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"ok": true, "demandRemoved": demandRemoved,
			"codesReopened": codesReopened, "daysRebuilt": daysRebuilt,
		})
	}
}

func createLink(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		itemID, err := uuid.Parse(chi.URLParam(r, "itemID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid item id")
			return
		}
		var req linkInput
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "channelId and channelCode are required")
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "link create failed")
			return
		}
		defer tx.Rollback(r.Context())

		res, err := addLinkTx(r.Context(), tx, itemID, req, caller.UserID)
		if err != nil {
			writeLinkError(w, err, "link create failed")
			return
		}
		if err := tx.Commit(r.Context()); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "link create failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{
			// The id is returned so a caller can offer "remove this mapping"
			// without a round trip to find what it just created.
			"id": res.ID,
			"ok": true, "rowsAdopted": res.RowsAdopted, "daysRebuilt": res.Days,
			"movedFrom": res.MovedFrom,
		})
	}
}

func castFor(field string) string {
	switch field {
	case "bufferPct", "wastagePctOverride", "crateKg", "nominalPackWeight",
		"weightVariancePct", "rateBandMin", "rateBandMax", "maxEntryQty", "gstRate":
		return "::numeric"
	case "uomConversions":
		return "::jsonb"
	}
	return ""
}

func itoa(n int) string { return strconv.Itoa(n) }

// emptyToNil maps an empty numeric string (what the admin form sends for an
// untouched optional field) to nil so it persists as NULL rather than failing
// an ”::numeric cast.
func emptyToNil(s *string) *string {
	if s == nil || *s == "" {
		return nil
	}
	return s
}

// reconcileCrate keeps crate_kg and uom_conversions["crate"] in agreement.
// uom_conversions is the source of truth (FR-ITM-03: an item's units are
// defined there, as JSON numbers so toBase can read them); crate_kg is the
// derived legacy column that purchase-list crate rounding still reads. If the
// map carries a crate factor it wins and crate_kg mirrors it; otherwise a bare
// crate_kg (e.g. from the compact create form) seeds the map. Returns the
// possibly-rewritten conversions JSON and the crate_kg to persist.
func reconcileCrate(convRaw json.RawMessage, crateKg *string) (json.RawMessage, *string) {
	if len(convRaw) == 0 {
		convRaw = json.RawMessage(`{}`)
	}
	conv := map[string]json.Number{}
	if err := json.Unmarshal(convRaw, &conv); err != nil {
		return convRaw, crateKg // unexpected shape — leave both untouched
	}
	if c, ok := conv["crate"]; ok {
		s := c.String()
		return convRaw, &s
	}
	if crateKg != nil && *crateKg != "" {
		conv["crate"] = json.Number(*crateKg)
		if b, err := json.Marshal(conv); err == nil {
			return b, crateKg
		}
	}
	return convRaw, crateKg
}

func isUniqueViolation(err error) bool {
	var pgErr interface{ SQLState() string }
	return errors.As(err, &pgErr) && pgErr.SQLState() == "23505"
}
