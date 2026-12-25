// Package pur implements the M5 planning half: turn the day requirement into
// a purchase list whose every number shows its working (FR-PUR-01..06).
// Purchase ENTRY (the mandi flow with pay-at-purchase) lands in B3.
//
// Formula (FR-PUR-01, additive, the SRS text):
//
//	gross = po_qty × (1 + buffer%/100 + wastage%/100)
//
// The additive form systematically under-buys high-wastage items (netting
// po_qty after w% loss needs division by (1−w), not multiplication by (1+w)).
// A yield-based variant is available per tenant via config
// purchase_formula = "yield":
//
//	gross = po_qty × (1 + buffer%/100) / (1 − wastage%/100)
//
// Default stays "additive" until the client signs off the amendment.
package pur

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xuri/excelize/v2"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
	"github.com/netsphere/fnv-platform/backend/internal/platform/uom"
)

func Register(reg *httpapi.Registrar, d modules.Deps) {
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/purchase-plans/generate", Module: rbac.PUR, Need: rbac.Write, Handler: generate(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/purchase-plans/{date}", Module: rbac.PUR, Need: rbac.Read, Handler: getPlan(d)})
	// Releasing is what puts the day's list on the buyers' phones. Full, not
	// Write: it is the moment somebody takes responsibility for a list being
	// ready to buy from, and it is the whole point of the gate that not
	// everyone who can edit the plan can also publish it.
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/purchase-plans/{date}/release", Module: rbac.PUR, Need: rbac.Full, Handler: releasePlan(d, true)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/purchase-plans/{date}/withdraw", Module: rbac.PUR, Need: rbac.Full, Handler: releasePlan(d, false)})
	reg.Handle(httpapi.Route{Method: http.MethodPatch, Pattern: "/purchase-plans/{date}/lines/{lineID}", Module: rbac.PUR, Need: rbac.Write, Handler: adjustLine(d)})
	registerEntries(reg, d)
}

// Inputs records the working shown on every line (FR-PUR-04).
type Inputs struct {
	POQty      string `json:"poQty"`
	BufferPct  string `json:"bufferPct"`
	WastagePct string `json:"wastagePct"`
	WastageSrc string `json:"wastageSrc"` // override | learned | none
	// Where the buffer came from, so a buyer reading the working can tell an
	// item somebody tuned from one riding on the tenant default.
	BufferSrc   string `json:"bufferSrc"` // item | tenant-default | none
	UsableStock string `json:"usableStock"`
	Gross       string `json:"gross"`
	Net         string `json:"net"`
	Rounding    string `json:"rounding"` // e.g. "5 crates × 20 kg" or "up to whole kg"
	Formula     string `json:"formula"`  // additive | yield
}

// usableStock is per FR-STK-08: current graded stock (A + B, tracked in the
// ledger by grade). Work-order reservations subtract from this when B4 lands.
func usableStock(ctx context.Context, tx pgx.Tx, itemID uuid.UUID) (dec.D, error) {
	return usableGradedStock(ctx, tx, itemID)
}

func tenantFormula(ctx context.Context, tx pgx.Tx) string {
	var raw []byte
	if err := tx.QueryRow(ctx, `SELECT config FROM tenants WHERE id = current_tenant()`).Scan(&raw); err != nil {
		return "additive"
	}
	var cfg struct {
		PurchaseFormula string `json:"purchase_formula"`
	}
	_ = json.Unmarshal(raw, &cfg)
	if cfg.PurchaseFormula == "yield" {
		return "yield"
	}
	return "additive"
}

// countStalenessDays is the FR-STK-12 threshold: an item not physically counted
// within this many days is flagged on the purchase list. Configurable per
// tenant; defaults to 7 when unset.
func countStalenessDays(ctx context.Context, tx pgx.Tx) int {
	var raw []byte
	if err := tx.QueryRow(ctx, `SELECT config FROM tenants WHERE id = current_tenant()`).Scan(&raw); err != nil {
		return 7
	}
	var cfg struct {
		Days int `json:"count_staleness_days"`
	}
	_ = json.Unmarshal(raw, &cfg)
	if cfg.Days > 0 {
		return cfg.Days
	}
	return 7
}

type planInput struct {
	ItemID uuid.UUID
	// The unit this buy line is in; an item can have more than one.
	PurchaseUOM string
	// The unit the item's STOCK is held in. Only a buy line in that same unit
	// can net off against on-hand stock.
	ItemBaseUOM string
	POQty       dec.D
	BufferPct   dec.D
	BufferSrc   string
	Wastage     dec.D
	WastageSrc  string
	CrateKg     *dec.D
}

func computeLine(in planInput, usable dec.D, formula string) (rounded dec.D, inputs Inputs) {
	hundred := dec.FromInt(100)
	one := dec.FromInt(1)

	var gross dec.D
	usedFormula := formula
	if formula == "yield" && in.Wastage.LessThan(dec.FromInt(95)) {
		// gross = po × (1 + buffer/100) / (1 − wastage/100)
		gross = in.POQty.Mul(one.Add(in.BufferPct.Div(hundred))).Div(one.Sub(in.Wastage.Div(hundred)))
	} else {
		usedFormula = "additive"
		gross = in.POQty.Mul(one.Add(in.BufferPct.Div(hundred)).Add(in.Wastage.Div(hundred)))
	}
	gross = dec.Qty(gross)

	net := gross.Sub(usable)
	if net.IsNegative() {
		net = dec.Zero
	}

	// The unit this line is bought in — the link's purchase unit, or the item's
	// own base unit when the link has none.
	buyUnit := in.PurchaseUOM
	if buyUnit == "" {
		buyUnit = in.ItemBaseUOM
	}
	rounding := "none"
	rounded = net
	if net.IsPositive() {
		switch {
		case in.CrateKg != nil && in.CrateKg.IsPositive() && in.PurchaseUOM == "kg":
			crates := net.Div(*in.CrateKg).Ceil()
			rounded = crates.Mul(*in.CrateKg)
			rounding = crates.String() + " crates × " + in.CrateKg.String() + " kg"
		case uom.IsCounted(buyUnit):
			// A counted unit cannot be split — you cannot buy half an avocado —
			// so round up to a whole one.
			rounded = net.Ceil()
			rounding = "up to whole unit"
		default:
			// A weight (kg, gram): a fraction is a real, buyable quantity. 100 g
			// of bel patra is 0.1 kg, not "round up to 1 kg" — keep it exact.
			rounded = net
			rounding = "none"
		}
	}

	inputs = Inputs{
		POQty:       in.POQty.String(),
		BufferPct:   in.BufferPct.String(),
		BufferSrc:   in.BufferSrc,
		WastagePct:  in.Wastage.String(),
		WastageSrc:  in.WastageSrc,
		UsableStock: usable.String(),
		Gross:       gross.String(),
		Net:         net.String(),
		Rounding:    rounding,
		Formula:     usedFormula,
	}
	return rounded, inputs
}

// generate computes/refreshes the plan for a date, preserving manual
// adjustments and flagging lines whose computed value changed (FR-PUR-06).
func generate(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		date := r.URL.Query().Get("date")
		if _, err := time.Parse("2006-01-02", date); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "date query param must be yyyy-mm-dd")
			return
		}
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "plan generation failed")
			return
		}
		defer tx.Rollback(ctx)

		generated, formula, err := GeneratePlanTx(ctx, tx, date)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "plan generation failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "plan generation failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"generated": generated, "formula": formula})
	}
}

// GeneratePlanTx (re)builds the day's buying list from the imported demand,
// inside a transaction the caller owns and commits. Extracted from the manual
// endpoint so an indent import can run it automatically — the whole point being
// that a supervisor never has to open the admin panel and press "generate"
// before buying can start on the phone.
//
// Idempotent for a date: it upserts, preserves any human adjustment, and drops
// lines whose item is no longer demanded. Returns how many lines it wrote and
// the formula it used.
// tenantDefaultBuffer is the FR-TEN-04 fallback applied to an item that has no
// buffer of its own. The knob has been in the config struct and on the Settings
// screen since that requirement landed, but nothing read it — so the number an
// operator typed there changed nothing. NULL on the item means "use this"; an
// explicit 0 on the item means "this one deliberately gets none".
func tenantDefaultBuffer(ctx context.Context, tx pgx.Tx) dec.D {
	var raw []byte
	if err := tx.QueryRow(ctx, `SELECT config FROM tenants WHERE id = current_tenant()`).Scan(&raw); err != nil {
		return dec.Zero
	}
	var cfg struct {
		DefaultBufferPct string `json:"default_buffer_pct"`
	}
	_ = json.Unmarshal(raw, &cfg)
	if cfg.DefaultBufferPct == "" {
		return dec.Zero
	}
	d, err := dec.New(cfg.DefaultBufferPct)
	if err != nil || d.IsNegative() {
		return dec.Zero
	}
	return d
}

func GeneratePlanTx(ctx context.Context, tx pgx.Tx, date string) (int, string, error) {
	formula := tenantFormula(ctx, tx)
	defaultBuffer := tenantDefaultBuffer(ctx, tx)

	rows, err := tx.Query(ctx, `
		SELECT pl.item_id,
		       COALESCE(NULLIF(pl.purchase_uom, ''), it.base_uom) AS buy_uom,
		       trim_scale(SUM(pl.base_qty))::text,
		       trim_scale(it.buffer_pct)::text,
		       trim_scale(it.wastage_pct_override)::text,
		       trim_scale(it.wastage_pct_learned)::text,
		       trim_scale(it.crate_kg)::text, it.base_uom, it.is_recipe
		FROM po_lines pl
		JOIN pos p     ON p.tenant_id = pl.tenant_id AND p.id = pl.po_id AND p.status = 'active'
		JOIN indents i ON i.tenant_id = pl.tenant_id AND i.id = p.indent_id AND i.status = 'active'
		JOIN items it  ON it.tenant_id = pl.tenant_id AND it.id = pl.item_id
		WHERE pl.tenant_id = current_tenant() AND i.fulfilment_date = $1::date
		-- One buy line per item PER UNIT (ADR 0007 rev 2): Green Chilli bought
		-- as both kg and pieces is two lines under one item, not one line whose
		-- number means neither.
		GROUP BY pl.item_id, buy_uom, it.buffer_pct, it.wastage_pct_override,
		         it.wastage_pct_learned, it.crate_kg, it.base_uom, it.is_recipe`,
		date)
	if err != nil {
		return 0, formula, err
	}
	var demands []planInput
	// Baskets ordered per recipe item — never bought directly, exploded into
	// their components below.
	recipeBaskets := map[uuid.UUID]dec.D{}
	for rows.Next() {
		var itemID uuid.UUID
		var buyUOM, poQty, itemBaseUOM string
		var buffer, override, learned, crateKg *string
		var isRecipe bool
		// 9 cols / 9 scans.
		if err := rows.Scan(&itemID, &buyUOM, &poQty, &buffer, &override, &learned, &crateKg, &itemBaseUOM, &isRecipe); err != nil {
			rows.Close()
			return 0, formula, err
		}
		if isRecipe {
			// A basket is assembled during packing, not bought. Record how many
			// were ordered and move on — its components carry the demand.
			recipeBaskets[itemID] = recipeBaskets[itemID].Add(dec.MustNew(poQty))
			continue
		}
		in := planInput{ItemID: itemID, PurchaseUOM: buyUOM, ItemBaseUOM: itemBaseUOM, POQty: dec.MustNew(poQty)}
		switch {
		case buffer != nil:
			in.BufferPct, in.BufferSrc = parseOr(buffer, dec.Zero), "item"
		case defaultBuffer.IsPositive():
			in.BufferPct, in.BufferSrc = defaultBuffer, "tenant-default"
		default:
			in.BufferPct, in.BufferSrc = dec.Zero, "none"
		}
		switch {
		case override != nil:
			in.Wastage, in.WastageSrc = parseOr(override, dec.Zero), "override"
		case learned != nil:
			in.Wastage, in.WastageSrc = parseOr(learned, dec.Zero), "learned"
		default:
			in.Wastage, in.WastageSrc = dec.Zero, "none"
		}
		if crateKg != nil {
			ck := parseOr(crateKg, dec.Zero)
			in.CrateKg = &ck
		}
		demands = append(demands, in)
	}
	rows.Close()

	// Explode every ordered basket into its components. A basket is never bought
	// directly (it is assembled during packing), so it contributes no buy line of
	// its own; instead each basket ordered adds (baskets x per-basket qty) to its
	// components' demand, merged in with whatever those components were ordered
	// for directly.
	if len(recipeBaskets) > 0 {
		if err := explodeRecipes(ctx, tx, recipeBaskets, &demands, defaultBuffer); err != nil {
			return 0, formula, err
		}
	}

	// Keyed item+unit, because one item can now produce several buy lines and
	// the cleanup below must not treat a second unit's line as orphaned.
	seen := make([]string, 0, len(demands))
	for _, in := range demands {
		usable := dec.Zero
		// The stock ledger holds one balance per item, in the item's own base
		// unit. Netting 5 kg of on-hand chilli off a line that asks for 30
		// PIECES would be subtracting one unit from another. Until stock is
		// tracked per unit, only the line in the item's own unit can net off;
		// the others plan their full demand, which over-buys rather than
		// under-buys and is the safe direction to be wrong in.
		if in.PurchaseUOM == in.ItemBaseUOM {
			var err error
			usable, err = usableStock(ctx, tx, in.ItemID)
			if err != nil {
				return 0, formula, err
			}
		}
		computed, inputs := computeLine(in, usable, formula)
		inputsJSON, _ := json.Marshal(inputs)

		if _, err := tx.Exec(ctx, `
			INSERT INTO purchase_plan_lines (tenant_id, id, fulfilment_date, item_id, computed_qty, inputs, purchase_uom)
			VALUES (current_tenant(), $1, $2::date, $3, $4, $5, $6)
			ON CONFLICT (tenant_id, fulfilment_date, item_id, purchase_uom) DO UPDATE SET
				-- Sticky: once the computed value has moved away from what the
				-- human adjusted against, it STAYS flagged until they re-adjust
				-- (which resets it to FALSE). Recomputing the flag fresh each run
				-- meant a second, no-op generate — now routine, since imports
				-- auto-generate — would silently clear a real "review me".
				changed_since_adjust = purchase_plan_lines.changed_since_adjust
				                       OR (purchase_plan_lines.adjusted_qty IS NOT NULL
				                           AND purchase_plan_lines.computed_qty <> EXCLUDED.computed_qty),
				computed_qty = EXCLUDED.computed_qty,
				inputs = EXCLUDED.inputs,
				updated_at = now()`,
			uuid.New(), date, in.ItemID, computed, inputsJSON, in.PurchaseUOM); err != nil {
			return 0, formula, err
		}
		seen = append(seen, in.ItemID.String()+"/"+in.PurchaseUOM)
	}

	if _, err := tx.Exec(ctx, `
		DELETE FROM purchase_plan_lines
		WHERE tenant_id = current_tenant() AND fulfilment_date = $1::date
		  AND adjusted_qty IS NULL
		  AND NOT ((item_id::text || '/' || purchase_uom) = ANY($2))`, date, seen); err != nil {
		return 0, formula, err
	}
	if _, err := tx.Exec(ctx, `
		UPDATE purchase_plan_lines
		SET computed_qty = 0, changed_since_adjust = TRUE, updated_at = now()
		WHERE tenant_id = current_tenant() AND fulfilment_date = $1::date
		  AND adjusted_qty IS NOT NULL
		  AND NOT ((item_id::text || '/' || purchase_uom) = ANY($2)) AND computed_qty <> 0`,
		date, seen); err != nil {
		return 0, formula, err
	}
	return len(seen), formula, nil
}

type planLine struct {
	ID     uuid.UUID `json:"id"`
	ItemID uuid.UUID `json:"itemId"`
	NameEn string    `json:"nameEn"`
	NameHi string    `json:"nameHi"`
	// The unit this line is BOUGHT in: the SKU's purchase unit where the
	// mapping names one, else the item's own. Despite the JSON name — kept
	// because both clients read it — this is NOT necessarily the item's base
	// UOM, and reading it as one is how a piece line gets shown as kilos.
	PurchaseUOM        string            `json:"baseUom"`
	ComputedQty        string            `json:"computedQty"`
	AdjustedQty        *string           `json:"adjustedQty"`
	FinalQty           string            `json:"finalQty"`
	Inputs             json.RawMessage   `json:"inputs"`
	ChangedSinceAdjust bool              `json:"changedSinceAdjust"`
	ByChannel          map[string]string `json:"byChannel"`
	// Stock-count freshness (FR-STK-12): the buyer is warned when an item's
	// on-hand figure has not been verified by a physical count recently, since
	// the net-required subtraction leans on that figure being right.
	LastCountedAt *string `json:"lastCountedAt"`
	CountStale    bool    `json:"countStale"`
}

func loadPlan(ctx context.Context, tx pgx.Tx, date string) ([]planLine, error) {
	rows, err := tx.Query(ctx, `
		SELECT l.id, l.item_id, it.name_en, it.name_hi,
		       COALESCE(NULLIF(l.purchase_uom, ''), it.base_uom) AS buy_uom,
		       trim_scale(l.computed_qty)::text, trim_scale(l.adjusted_qty)::text,
		       l.inputs, l.changed_since_adjust
		FROM purchase_plan_lines l
		JOIN items it ON it.tenant_id = l.tenant_id AND it.id = l.item_id
		WHERE l.tenant_id = current_tenant() AND l.fulfilment_date = $1::date
		-- Item first, then unit, so an item's several buy lines sit together
		-- and the UI can nest them under one name.
		ORDER BY it.name_en, buy_uom`, date)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	lines := []planLine{}
	for rows.Next() {
		var l planLine
		if err := rows.Scan(&l.ID, &l.ItemID, &l.NameEn, &l.NameHi, &l.PurchaseUOM,
			&l.ComputedQty, &l.AdjustedQty, &l.Inputs, &l.ChangedSinceAdjust); err != nil {
			return nil, err
		}
		l.FinalQty = l.ComputedQty
		if l.AdjustedQty != nil {
			l.FinalQty = *l.AdjustedQty
		}
		l.ByChannel = map[string]string{}
		lines = append(lines, l)
	}
	rows.Close()

	// Channel breakdown per item (FR-PUR-03 interim columns).
	chRows, err := tx.Query(ctx, `
		SELECT pl.item_id,
		       COALESCE(NULLIF(pl.purchase_uom, ''), it.base_uom) AS buy_uom,
		       c.code, trim_scale(SUM(pl.base_qty))::text
		FROM po_lines pl
		JOIN pos p     ON p.tenant_id = pl.tenant_id AND p.id = pl.po_id AND p.status = 'active'
		JOIN indents i ON i.tenant_id = pl.tenant_id AND i.id = p.indent_id AND i.status = 'active'
		JOIN channels c ON c.tenant_id = pl.tenant_id AND c.id = i.channel_id
		JOIN items it  ON it.tenant_id = pl.tenant_id AND it.id = pl.item_id
		WHERE pl.tenant_id = current_tenant() AND i.fulfilment_date = $1::date
		-- Per unit as well as per item, or the kg line claims the piece line's
		-- channels: Green Chilli would show "Blinkit 30" against its 5.2 kg.
		GROUP BY pl.item_id, buy_uom, c.code`, date)
	if err != nil {
		return nil, err
	}
	defer chRows.Close()
	byItem := map[string]map[string]string{}
	for chRows.Next() {
		var itemID uuid.UUID
		var buyUOM, code, qty string
		if err := chRows.Scan(&itemID, &buyUOM, &code, &qty); err != nil {
			return nil, err
		}
		key := itemID.String() + "/" + buyUOM
		if byItem[key] == nil {
			byItem[key] = map[string]string{}
		}
		byItem[key][code] = qty
	}
	for i := range lines {
		if m, ok := byItem[lines[i].ItemID.String()+"/"+lines[i].PurchaseUOM]; ok {
			lines[i].ByChannel = m
		}
	}

	// Stock-count freshness (FR-STK-12). An item with no count row is stale by
	// definition (never counted); one counted longer ago than the configured
	// window is flagged so the buyer knows the on-hand figure is unverified.
	days := countStalenessDays(ctx, tx)
	type freshness struct {
		at    time.Time
		stale bool
	}
	lastCount := map[uuid.UUID]freshness{}
	cntRows, err := tx.Query(ctx, `
		SELECT item_id, MAX(created_at),
		       MAX(created_at) < now() - make_interval(days => $1)
		FROM stock_adjustments
		WHERE tenant_id = current_tenant() AND source = 'count'
		GROUP BY item_id`, days)
	if err != nil {
		return nil, err
	}
	defer cntRows.Close()
	for cntRows.Next() {
		var itemID uuid.UUID
		var f freshness
		if err := cntRows.Scan(&itemID, &f.at, &f.stale); err != nil {
			return nil, err
		}
		lastCount[itemID] = f
	}
	if err := cntRows.Err(); err != nil {
		return nil, err
	}
	for i := range lines {
		if f, ok := lastCount[lines[i].ItemID]; ok {
			at := f.at.UTC().Format(time.RFC3339)
			lines[i].LastCountedAt = &at
			lines[i].CountStale = f.stale
		} else {
			lines[i].CountStale = true // never counted
		}
	}
	return lines, nil
}

func getPlan(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		date := chi.URLParam(r, "date")
		if _, err := time.Parse("2006-01-02", date); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "date must be yyyy-mm-dd")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "plan load failed")
			return
		}
		defer tx.Rollback(r.Context())

		lines, err := loadPlan(r.Context(), tx, date)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "plan load failed")
			return
		}
		if r.URL.Query().Get("export") == "xlsx" {
			exportXLSX(w, date, lines)
			return
		}

		// An unmapped code is demand this list DOES NOT CONTAIN. The count has
		// always existed on the orders screen, which is no help to the person
		// reading the buy list: twice this estate has had a buyer working from
		// a list that was quietly short, with nothing on it to say so. The
		// figures ride along with the list itself so the warning cannot be on a
		// page nobody opened.
		// Codes and rows only, deliberately no quantity total: the unmapped rows
		// are denominated in whatever units their channels used ("30 cm",
		// "1 pack", "250 g"), so summing them produces a figure that looks
		// precise and means nothing.
		var unmappedCodes, unmappedRows int
		if err := tx.QueryRow(r.Context(), `
			SELECT COUNT(DISTINCT q.channel_code), COUNT(*)
			FROM quarantine_rows q
			JOIN indents i ON i.tenant_id = q.tenant_id AND i.id = q.indent_id
			WHERE q.tenant_id = current_tenant() AND q.status = 'open'
			  AND i.status = 'active' AND i.fulfilment_date = $1::date`,
			date).Scan(&unmappedCodes, &unmappedRows); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "plan load failed")
			return
		}

		// The admin sees the plan whether or not it is released — an incomplete
		// list is exactly what the person doing the mapping needs to look at.
		// Only the phones are gated.
		var releasedAt *string
		var releasedBy *string
		if err := tx.QueryRow(r.Context(), `
			SELECT r.released_at::text, u.name
			FROM purchase_plan_releases r
			LEFT JOIN users u ON u.tenant_id = r.tenant_id AND u.id = r.released_by
			WHERE r.tenant_id = current_tenant() AND r.fulfilment_date = $1::date`,
			date).Scan(&releasedAt, &releasedBy); err != nil && !errors.Is(err, pgx.ErrNoRows) {
			httpapi.WriteError(w, http.StatusInternalServerError, "plan load failed")
			return
		}

		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"date": date, "lines": lines,
			"complete":      unmappedCodes == 0,
			"unmappedCodes": unmappedCodes,
			"unmappedRows":  unmappedRows,
			"released":      releasedAt != nil,
			"releasedAt":    releasedAt,
			"releasedBy":    releasedBy,
		})
	}
}

// exportXLSX writes the purchase list with per-channel breakdown columns
// (FR-PUR-03 interim; exact client sheet layouts lock after Q-05).
func exportXLSX(w http.ResponseWriter, date string, lines []planLine) {
	channels := map[string]bool{}
	for _, l := range lines {
		for c := range l.ByChannel {
			channels[c] = true
		}
	}
	chCols := make([]string, 0, len(channels))
	for c := range channels {
		chCols = append(chCols, c)
	}
	sortStrings(chCols)

	f := excelize.NewFile()
	sheet := f.GetSheetName(0)
	headers := append([]string{"Item", "Hindi", "UOM"}, chCols...)
	headers = append(headers, "Computed", "Adjusted", "Final", "Working")
	for i, h := range headers {
		cell, _ := excelize.CoordinatesToCellName(i+1, 1)
		_ = f.SetCellValue(sheet, cell, h)
	}
	for rowIdx, l := range lines {
		var inputs Inputs
		_ = json.Unmarshal(l.Inputs, &inputs)
		working := "PO " + inputs.POQty + " +buf " + inputs.BufferPct + "% +waste " + inputs.WastagePct +
			"% -stock " + inputs.UsableStock + " → " + inputs.Net + "; " + inputs.Rounding
		values := []any{l.NameEn, l.NameHi, l.PurchaseUOM}
		for _, c := range chCols {
			values = append(values, l.ByChannel[c])
		}
		adjusted := ""
		if l.AdjustedQty != nil {
			adjusted = *l.AdjustedQty
		}
		values = append(values, l.ComputedQty, adjusted, l.FinalQty, working)
		for colIdx, v := range values {
			cell, _ := excelize.CoordinatesToCellName(colIdx+1, rowIdx+2)
			_ = f.SetCellValue(sheet, cell, v)
		}
	}
	w.Header().Set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
	w.Header().Set("Content-Disposition", `attachment; filename="purchase-list-`+date+`.xlsx"`)
	w.WriteHeader(http.StatusOK)
	_ = f.Write(w)
}

// adjustLine stores a manual quantity beside the computed one (FR-PUR-05);
// null clears the adjustment.
func adjustLine(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		lineID, err := uuid.Parse(chi.URLParam(r, "lineID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid line id")
			return
		}
		var req struct {
			AdjustedQty *string `json:"adjustedQty"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid body")
			return
		}
		var adjusted *dec.D
		if req.AdjustedQty != nil && strings.TrimSpace(*req.AdjustedQty) != "" {
			q, err := dec.New(*req.AdjustedQty)
			if err != nil || q.IsNegative() {
				httpapi.WriteError(w, http.StatusBadRequest, "adjustedQty must be a non-negative number")
				return
			}
			q = dec.Qty(q)
			adjusted = &q
		}

		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "adjustment failed")
			return
		}
		defer tx.Rollback(r.Context())

		tag, err := tx.Exec(r.Context(), `
			UPDATE purchase_plan_lines
			SET adjusted_qty = $2, changed_since_adjust = FALSE, updated_at = now()
			WHERE tenant_id = current_tenant() AND id = $1`, lineID, adjusted)
		if err != nil || tag.RowsAffected() == 0 {
			httpapi.WriteError(w, http.StatusNotFound, "plan line not found")
			return
		}
		if err := tx.Commit(r.Context()); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "adjustment failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}

func parseOr(s *string, def dec.D) dec.D {
	if s == nil {
		return def
	}
	d, err := dec.New(*s)
	if err != nil {
		return def
	}
	return d
}

func sortStrings(s []string) {
	for i := 1; i < len(s); i++ {
		for j := i; j > 0 && s[j] < s[j-1]; j-- {
			s[j], s[j-1] = s[j-1], s[j]
		}
	}
}
