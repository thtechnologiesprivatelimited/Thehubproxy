package pck

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"sort"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/ledger"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
	"github.com/netsphere/fnv-platform/backend/internal/platform/uom"
)

/*
generatePlan turns the day's store orders into packing work, assigned.

A real day is 126 items across 11 store POs — 589 store-item lines. Authoring
those by hand, one target quantity at a time, is roughly an hour and a half of
tapping before anyone packs anything, and it cannot be done from the phone at
all because store allotment is admin-only. So the supervisor's job is changed
from writing the plan to reviewing one.

Two rules shape the output, and both matter more than the convenience:

  - The target is what the STORE ORDERED. A counted item (base_uom piece, pack,
    tray…) gets its full ordered quantity, and short stock shows up as a
    shortage against it — 5 packed of 6 ordered, not a quietly rewritten target
    of 5 that reads 100% complete. A short day must look short.

    Weighed items (kg) still share short stock PROPORTIONALLY rather than
    serving the first few stores in full and leaving the rest with nothing:
    a shortfall belongs everywhere, not hidden until a driver reaches the last
    shop. The difference is that you can send 4.7 kg of tomato to soften a
    shortage; you cannot send 0.7 of an avocado.

  - Work already assigned is left alone. Re-running after buying more produce
    tops the plan up rather than duplicating it, so the button is safe to press
    whenever fresh stock lands.

Packers are given whole store-item lines, balanced on quantity rather than line
count: forty lines of coriander is not the same shift as forty of watermelon.
*/

type generatedLine struct {
	StoreID uuid.UUID
	ItemID  uuid.UUID
	Grade   string
	Qty     dec.D
}

func generatePlan(d modules.Deps) http.HandlerFunc {
	type skipped struct {
		Item   string `json:"item"`
		Reason string `json:"reason"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		date := r.URL.Query().Get("date")
		if _, err := time.Parse("2006-01-02", date); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "date must be yyyy-mm-dd")
			return
		}
		var req struct {
			// Grade to pack from; A unless told otherwise.
			Grade string `json:"grade"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		grade := req.Grade
		if grade != "A" && grade != "B" {
			grade = "A"
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "plan generation failed")
			return
		}
		defer tx.Rollback(ctx)

		// Generation no longer assigns packers. It lays out the day's work as an
		// unbound pool — one work order per store — and a supervisor hands the
		// items to packers by category from the Assign screen. See poolLines.
		demand, names, err := storeDemand(ctx, tx, date)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "plan generation failed")
			return
		}
		if len(demand) == 0 {
			httpapi.WriteError(w, http.StatusBadRequest,
				"nothing ordered for this date — import an order file first")
			return
		}

		itemIDs := make([]uuid.UUID, 0, len(demand))
		for id := range demand {
			itemIDs = append(itemIDs, id)
		}
		isPack, err := packItemSet(ctx, tx, itemIDs)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "plan generation failed")
			return
		}
		// Which of the ordered items are Cut & Process baskets. A basket has no
		// stock of its own — it is assembled during packing from its components —
		// so it never goes through the stock gate below; it is a counted item and
		// gets its full ordered quantity, with any component shortfall showing up
		// as a shortage when the packer assembles it.
		isRecipe, err := recipeItemSet(ctx, tx, itemIDs)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "plan generation failed")
			return
		}
		// packItemSet only recognises an item whose marketplace label spells out
		// a pack count ("3Units(350-380g)"). base_uom is the fact underneath:
		// an item counted in pieces cannot take a fraction whatever the
		// marketplace called it. ADR 0007 — never read the unit off the wording.
		baseUnits, err := itemBaseUnits(ctx, tx, itemIDs)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "plan generation failed")
			return
		}
		// And what one pack is for each store, so a weighed item sold in fixed
		// packs is shared in whole packs rather than in kilograms.
		steps, err := packSteps(ctx, tx, itemIDs)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "plan generation failed")
			return
		}

		var lines []generatedLine
		skips := []skipped{}
		// Reported back so nobody has to discover after the fact that stock was
		// called grade A without anyone looking at it.
		autoGraded := []autoGrade{}
		for itemID, byStore := range demand {
			// A basket is assembled from its components during packing; it holds no
			// stock itself, so it skips the stock gate and takes its full ordered
			// quantity like any counted item.
			if isRecipe[itemID] {
				lines = append(lines, orderTargets(itemID, grade, byStore)...)
				continue
			}
			avail, err := unreservedStock(ctx, tx, itemID, grade)
			if err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "plan generation failed")
				return
			}
			// Produce that arrived but was never graded should still be
			// packable. It sits in the ungraded bucket, and a work order that
			// merely POINTED at it would be a task the packer cannot finish:
			// packing debits <item>/<grade> and the ledger refuses to take A
			// out of an account holding none. So the stock is actually moved.
			//
			// Only as much as the day needs is moved, and only into A. The rest
			// stays ungraded and available to a real grading, which is the only
			// step that can tell A from B.
			if !avail.IsPositive() && grade == "A" {
				want := dec.Zero
				for _, q := range byStore {
					want = want.Add(q)
				}
				moved, err := autoGradeForPacking(ctx, tx, caller.UserID, itemID, want)
				if err != nil {
					httpapi.WriteError(w, http.StatusInternalServerError, "plan generation failed")
					return
				}
				if moved.IsPositive() {
					autoGraded = append(autoGraded, autoGrade{names[itemID], moved.String()})
					avail = moved
				}
			}
			if !avail.IsPositive() {
				skips = append(skips, skipped{names[itemID], "no grade-" + grade + " and no ungraded stock"})
				continue
			}
			// The target is what the STORE ORDERED, not what stock happens to
			// cover. Short stock is packed as far as it goes and the rest
			// recorded as shortage.
			//
			// This used to apply only to items packItemSet recognised — a test
			// that regex-matches a digit in the marketplace label ("3Units
			// (350-380g)"). An avocado whose conversion reads {"TRAY": 20} has
			// no digit, so it fell to the stock-capped path and a store that
			// ordered 6 was given a target of 5. The packer then packed 5 of 5
			// and the board read 100% complete while the shop went short: the
			// day looked finished precisely because it was short.
			//
			// base_uom decides it now, per ADR 0007 — never the file's wording.
			if isPack[itemID] || uom.IsCounted(baseUnits[itemID]) {
				lines = append(lines, orderTargets(itemID, grade, byStore)...)
			} else {
				lines = append(lines,
					allocate(itemID, grade, byStore, avail, false, steps[itemID])...)
			}
		}
		if len(lines) == 0 {
			httpapi.WriteJSON(w, http.StatusOK, map[string]any{
				"created": 0, "workOrders": 0, "skipped": skips, "autoGraded": autoGraded,
				"message": "nothing could be assigned — grade and confirm stock first",
			})
			return
		}

		created, orders, err := poolLines(ctx, tx, date, lines, caller.UserID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "plan generation failed")
			return
		}
		if err := audit.Record(ctx, tx, caller.UserID, "packing.plan_generated", "date", date,
			nil, map[string]any{"lines": created, "workOrders": orders, "grade": grade}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "plan generation failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "plan generation failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{
			"created": created, "workOrders": orders, "skipped": skips, "autoGraded": autoGraded,
		})
	}
}

// storeDemand is what each store still needs of each item, net of work already
// assigned today, so re-running tops up instead of duplicating.
func storeDemand(ctx context.Context, tx pgx.Tx, date string) (map[uuid.UUID]map[uuid.UUID]dec.D, map[uuid.UUID]string, error) {
	// Grouped by purchase_uom, NOT collapsed with a single SUM(base_qty).
	//
	// po_lines.base_qty is denominated in that line's purchase_uom — migration
	// 0026 says so outright — and one item can carry demand in two units on the
	// same day. Dasheri Mango on 2026-08-08 is 196 PIECES across eight Blinkit
	// stores and 6.5 KG across three Flipkart ones. Summing those gave 202.5,
	// shared out against a ledger balance in kilograms: the Blinkit stores
	// absorbed 96.8% of the stock instead of 84.1%, the Flipkart stores got
	// about a fifth of their due, and the resulting target_qty — a kilogram
	// figure derived from a piece count — reached the packer labelled "kg".
	//
	// 8 cols / 8 scans.
	rows, err := tx.Query(ctx, `
		SELECT pl.item_id, i.name_en, p.store_id, SUM(pl.base_qty) AS demand,
		       pl.purchase_uom, i.base_uom, i.uom_conversions,
		       COALESCE((SELECT SUM(l.target_qty) FROM work_order_lines l
		                 JOIN work_orders wo ON wo.tenant_id = l.tenant_id AND wo.id = l.work_order_id
		                 WHERE l.tenant_id = pl.tenant_id AND l.item_id = pl.item_id
		                   AND l.store_id = p.store_id AND wo.fulfilment_date = $1::date
		                   AND l.status <> 'cancelled'), 0) AS assigned
		FROM po_lines pl
		JOIN pos p ON p.tenant_id = pl.tenant_id AND p.id = pl.po_id AND p.status = 'active'
		JOIN indents ind ON ind.tenant_id = pl.tenant_id AND ind.id = p.indent_id AND ind.status = 'active'
		JOIN items i ON i.tenant_id = pl.tenant_id AND i.id = pl.item_id AND i.status = 'active'
		WHERE pl.tenant_id = current_tenant() AND ind.fulfilment_date = $1::date
		GROUP BY pl.item_id, i.name_en, p.store_id, pl.purchase_uom,
		         i.base_uom, i.uom_conversions, pl.tenant_id`, date)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()

	// `assigned` is already in the item's own unit — it is target_qty, which is
	// what this function produced on the last run. It is therefore subtracted
	// ONCE per (item, store), after every unit row has been folded in; doing it
	// per row would deduct the same assigned work once for each unit.
	wanted := map[uuid.UUID]map[uuid.UUID]dec.D{}
	assignedBy := map[uuid.UUID]map[uuid.UUID]dec.D{}
	names := map[uuid.UUID]string{}
	for rows.Next() {
		var itemID, storeID uuid.UUID
		var name, purchaseUOM, baseUOM string
		var conversions []byte
		var want, assigned dec.D
		if err := rows.Scan(&itemID, &name, &storeID, &want,
			&purchaseUOM, &baseUOM, &conversions, &assigned); err != nil {
			return nil, nil, err
		}
		// No crate weight: a marketplace never orders in crates, and supplying
		// one would invent a conversion the order never implied.
		inBase, ok := uom.ToItemUnit(want, purchaseUOM, baseUOM, conversions, nil)
		if !ok {
			// Nothing on the item can express this unit in the item's own.
			// Skip rather than guess — unmet demand stays visible, whereas a
			// fabricated factor quietly packs and ships the wrong quantity.
			continue
		}
		names[itemID] = name
		if wanted[itemID] == nil {
			wanted[itemID] = map[uuid.UUID]dec.D{}
			assignedBy[itemID] = map[uuid.UUID]dec.D{}
		}
		wanted[itemID][storeID] = wanted[itemID][storeID].Add(inBase)
		assignedBy[itemID][storeID] = assigned
	}
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}

	demand := map[uuid.UUID]map[uuid.UUID]dec.D{}
	for itemID, byStore := range wanted {
		for storeID, want := range byStore {
			outstanding := want.Sub(assignedBy[itemID][storeID])
			if !outstanding.IsPositive() {
				continue
			}
			if demand[itemID] == nil {
				demand[itemID] = map[uuid.UUID]dec.D{}
			}
			demand[itemID][storeID] = outstanding
		}
	}
	return demand, names, nil
}

func unreservedStock(ctx context.Context, tx pgx.Tx, itemID uuid.UUID, grade string) (dec.D, error) {
	var balance dec.D
	if err := tx.QueryRow(ctx, `
		SELECT COALESCE((SELECT cached_balance FROM ledger_accounts
		WHERE tenant_id = current_tenant() AND kind = 'stock_item' AND key = $1), 0)`,
		itemID.String()+"/"+grade).Scan(&balance); err != nil {
		return dec.Zero, err
	}
	reserved, err := ReservedFor(ctx, tx, itemID, grade)
	if err != nil {
		return dec.Zero, err
	}
	return balance.Sub(reserved), nil
}

// allocate splits one item's available stock across the stores that want it.
// Short stock is shared proportionally: every store gets the same fraction of
// what it asked for, so a shortfall shows up everywhere rather than hiding
// until the last drop of the round.
//
// counted says the item is measured in whole things — pieces, packs, trays.
// For those the proportional share is rounded to whole units by the
// largest-remainder method, because "pack 0.94 avocados" is not an instruction
// anyone can follow. Weighed items keep the exact fractional share.
func allocate(
	itemID uuid.UUID, grade string, byStore map[uuid.UUID]dec.D, avail dec.D,
	counted bool, stepOf map[uuid.UUID]dec.D,
) []generatedLine {
	stores := make([]uuid.UUID, 0, len(byStore))
	total := dec.Zero
	for s, q := range byStore {
		stores = append(stores, s)
		total = total.Add(q)
	}
	// Stable order so a re-run produces the same plan.
	sort.Slice(stores, func(i, j int) bool { return stores[i].String() < stores[j].String() })

	full := avail.Cmp(total) >= 0
	// Whole units are required when the ITEM is counted (half an avocado is not
	// a thing) OR when the store is handed a fixed PACK (0.909 kg of a 500 g
	// product is 1.82 packs, equally not a thing). Divisibility of the stock is
	// not the question — indivisibility of what the customer receives is.
	if !full && (counted || len(stepOf) > 0) {
		steps := stepOf
		if counted && steps == nil {
			steps = map[uuid.UUID]dec.D{}
		}
		return allocateWhole(itemID, grade, byStore, stores, avail, total, steps)
	}

	out := make([]generatedLine, 0, len(stores))
	remaining := avail
	for i, s := range stores {
		want := byStore[s]
		give := want
		if !full {
			// Proportional share; the last store absorbs the rounding so the
			// parts always sum to exactly what is available.
			if i == len(stores)-1 {
				give = remaining
			} else {
				give = dec.Qty(want.Mul(avail).Div(total))
			}
		}
		if give.Cmp(remaining) > 0 {
			give = remaining
		}
		if !give.IsPositive() {
			continue
		}
		out = append(out, generatedLine{StoreID: s, ItemID: itemID, Grade: grade, Qty: give})
		remaining = remaining.Sub(give)
	}
	return out
}

// allocateWhole shares short stock of a counted item in whole units.
//
// Largest remainder: floor every store's proportional share, then hand the
// units left over to the stores with the biggest discarded fraction, one each.
// The parts sum to exactly the available whole units — nothing is invented to
// make a store's number look tidy, and nothing evaporates in rounding.
func allocateWhole(
	itemID uuid.UUID, grade string,
	byStore map[uuid.UUID]dec.D, stores []uuid.UUID,
	avail, total dec.D,
	// What one indivisible unit is FOR THIS STORE. 1 for a counted item; the
	// channel's pack size for something weighed but sold in fixed packs. Per
	// store because pack size lives on the channel link, and one item can be a
	// 500 g pack on one marketplace and a 250 g pack on another.
	stepOf map[uuid.UUID]dec.D,
) []generatedLine {
	one := dec.FromInt(1)
	step := func(s uuid.UUID) dec.D {
		if v, ok := stepOf[s]; ok && v.IsPositive() {
			return v
		}
		return one
	}

	type share struct {
		store uuid.UUID
		give  dec.D
		frac  dec.D
		want  dec.D
		step  dec.D
	}
	shares := make([]share, 0, len(stores))
	handed := dec.Zero
	for _, s := range stores {
		want := byStore[s]
		st := step(s)
		// Whole steps only. A store's share is floored to a multiple of its own
		// pack: 0.909 kg of a 500 g product is 1.82 packs, which is not a thing
		// anyone can hand over.
		exact := want.Mul(avail).Div(total)
		units := exact.Div(st)
		floorUnits := units.Floor()
		give := floorUnits.Mul(st)
		shares = append(shares, share{
			store: s, give: give, frac: units.Sub(floorUnits), want: want, step: st,
		})
		handed = handed.Add(give)
	}

	// Leftover stock to the largest discarded fractions first. Ties break on
	// store id so a re-run produces the same plan — the same reason the caller
	// sorts. One WHOLE step at a time, so nobody ends on a part pack.
	left := avail.Sub(handed)
	idx := make([]int, len(shares))
	for i := range idx {
		idx[i] = i
	}
	sort.SliceStable(idx, func(a, b int) bool {
		x, y := shares[idx[a]], shares[idx[b]]
		if c := y.frac.Cmp(x.frac); c != 0 {
			return c < 0
		}
		return x.store.String() < y.store.String()
	})
	for _, i := range idx {
		st := shares[i].step
		if left.Cmp(st) < 0 {
			continue // not enough left for a whole pack here; a smaller one may fit
		}
		// Never push a store above what it actually ordered.
		if shares[i].give.Add(st).Cmp(shares[i].want) > 0 {
			continue
		}
		shares[i].give = shares[i].give.Add(st)
		left = left.Sub(st)
	}

	out := make([]generatedLine, 0, len(shares))
	for _, s := range stores {
		for _, sh := range shares {
			if sh.store == s && sh.give.IsPositive() {
				out = append(out, generatedLine{StoreID: s, ItemID: itemID, Grade: grade, Qty: sh.give})
			}
		}
	}
	return out
}

// packItemSet reports which of the given items are count-ordered (packed by the
// piece). Those get their full ordered pack count as the target instead of a
// fractional stock share, because a packer cannot make 0.65 of a pack.
func packItemSet(ctx context.Context, tx pgx.Tx, ids []uuid.UUID) (map[uuid.UUID]bool, error) {
	set := map[uuid.UUID]bool{}
	if len(ids) == 0 {
		return set, nil
	}
	rows, err := tx.Query(ctx, `
		SELECT id, uom_conversions FROM items
		WHERE tenant_id = current_tenant() AND id = ANY($1)`, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id uuid.UUID
		var raw []byte
		if err := rows.Scan(&id, &raw); err != nil {
			return nil, err
		}
		conv := map[string]float64{}
		if json.Unmarshal(raw, &conv) == nil {
			if _, _, _, ok := packInfo(conv); ok {
				set[id] = true
			}
		}
	}
	return set, rows.Err()
}

// componentQty is one component of a basket and how much of it one basket holds,
// expressed in that component's own stock (base) unit.
type componentQty struct {
	ItemID        uuid.UUID
	PerBasketBase dec.D
}

// recipeComponentsBase returns a basket's bill of materials with each component
// quantity converted to the component's base unit, ready to debit from stock.
func recipeComponentsBase(ctx context.Context, tx pgx.Tx, recipeID uuid.UUID) ([]componentQty, error) {
	rows, err := tx.Query(ctx, `
		SELECT rc.component_item_id, trim_scale(rc.qty)::text, rc.uom, ci.base_uom, ci.uom_conversions
		FROM recipe_components rc
		JOIN items ci ON ci.tenant_id = rc.tenant_id AND ci.id = rc.component_item_id
		WHERE rc.tenant_id = current_tenant() AND rc.recipe_item_id = $1`, recipeID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []componentQty
	for rows.Next() {
		var compID uuid.UUID
		var qtyStr, uomStr, compBase string
		var conv []byte
		if err := rows.Scan(&compID, &qtyStr, &uomStr, &compBase, &conv); err != nil {
			return nil, err
		}
		perBase, ok := uom.ToItemUnit(dec.MustNew(qtyStr), uomStr, compBase, conv, nil)
		if !ok {
			// The component's recipe unit cannot be expressed in its base unit.
			// Skip rather than debit a fabricated quantity from stock.
			continue
		}
		out = append(out, componentQty{ItemID: compID, PerBasketBase: perBase})
	}
	return out, rows.Err()
}

// recipeItemSet reports which of the given items are Cut & Process baskets.
func recipeItemSet(ctx context.Context, tx pgx.Tx, ids []uuid.UUID) (map[uuid.UUID]bool, error) {
	set := map[uuid.UUID]bool{}
	if len(ids) == 0 {
		return set, nil
	}
	rows, err := tx.Query(ctx, `
		SELECT id FROM items
		WHERE tenant_id = current_tenant() AND id = ANY($1) AND is_recipe = true`, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id uuid.UUID
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		set[id] = true
	}
	return set, rows.Err()
}

// itemBaseUnits returns each item's base_uom — the unit every stock quantity
// for that item is denominated in, and the only trustworthy answer to whether
// it can be split.
func itemBaseUnits(ctx context.Context, tx pgx.Tx, ids []uuid.UUID) (map[uuid.UUID]string, error) {
	out := map[uuid.UUID]string{}
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := tx.Query(ctx, `
		SELECT id, base_uom FROM items
		WHERE tenant_id = current_tenant() AND id = ANY($1)`, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id uuid.UUID
		var base string
		if err := rows.Scan(&id, &base); err != nil {
			return nil, err
		}
		out[id] = base
	}
	return out, rows.Err()
}

// packSteps gives, per item and store, the size of one indivisible unit for
// that store — the pack size on the link between the item and the STORE's
// channel.
//
// Per store, not per item, because pack size is a per-channel fact: the same
// potato is a 500 g pack on one marketplace and a 250 g pack on another, and
// the smallest thing each store can be handed differs accordingly.
func packSteps(ctx context.Context, tx pgx.Tx, ids []uuid.UUID) (map[uuid.UUID]map[uuid.UUID]dec.D, error) {
	out := map[uuid.UUID]map[uuid.UUID]dec.D{}
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := tx.Query(ctx, `
		SELECT icl.item_id, st.id, trim_scale(icl.pack_qty)::text
		FROM item_channel_links icl
		JOIN stores st ON st.tenant_id = icl.tenant_id AND st.channel_id = icl.channel_id
		WHERE icl.tenant_id = current_tenant() AND icl.item_id = ANY($1)
		  AND icl.pack_qty IS NOT NULL AND icl.pack_qty > 0`, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var item, store uuid.UUID
		var qty string
		if err := rows.Scan(&item, &store, &qty); err != nil {
			return nil, err
		}
		if out[item] == nil {
			out[item] = map[uuid.UUID]dec.D{}
		}
		out[item][store] = dec.MustNew(qty)
	}
	return out, rows.Err()
}

// orderTargets gives each store its full ordered quantity for a count item.
// byStore already holds the ordered base qty (packs × kgPerPack), so it is a
// whole number of packs by construction — no proportional cut, no rounding.
func orderTargets(itemID uuid.UUID, grade string, byStore map[uuid.UUID]dec.D) []generatedLine {
	stores := make([]uuid.UUID, 0, len(byStore))
	for s := range byStore {
		stores = append(stores, s)
	}
	sort.Slice(stores, func(i, j int) bool { return stores[i].String() < stores[j].String() })
	out := make([]generatedLine, 0, len(stores))
	for _, s := range stores {
		if want := byStore[s]; want.IsPositive() {
			out = append(out, generatedLine{StoreID: s, ItemID: itemID, Grade: grade, Qty: want})
		}
	}
	return out
}

// poolLines lays the day's work out as an unbound pool: one work order per
// store, each holding that store's lines, with no packer set. A supervisor
// hands the items out afterwards from the Assign screen.
//
// One order per store per day, upserted, so re-running after fresh stock lands
// tops the same order up instead of leaving the supervisor a second order for
// the same store to reconcile. storeDemand has already netted out what was
// generated before, so a re-run only adds the newly coverable lines.
//
// The store is the grain that cannot be split across two packers (the assign
// endpoint enforces it), which is why the work order is per store rather than,
// say, per channel.
func poolLines(ctx context.Context, tx pgx.Tx, date string, lines []generatedLine, createdBy uuid.UUID) (int, int, error) {
	// Group the day's lines by the store they are destined for.
	byStore := map[uuid.UUID][]generatedLine{}
	order := []uuid.UUID{}
	for _, l := range lines {
		if _, seen := byStore[l.StoreID]; !seen {
			order = append(order, l.StoreID)
		}
		byStore[l.StoreID] = append(byStore[l.StoreID], l)
	}
	// Stable store order so a re-run behaves the same way twice.
	sort.Slice(order, func(i, j int) bool { return order[i].String() < order[j].String() })

	created, orders := 0, 0
	for _, storeID := range order {
		// One unbound work order per store per day. ON CONFLICT returns the
		// existing order's id, so a re-run adds lines to it rather than a second.
		var woID uuid.UUID
		if err := tx.QueryRow(ctx, `
			INSERT INTO work_orders (tenant_id, id, fulfilment_date, store_id, created_by)
			VALUES (current_tenant(), $1, $2::date, $3, $4)
			ON CONFLICT (tenant_id, fulfilment_date, store_id) WHERE store_id IS NOT NULL
			DO UPDATE SET updated_at = now()
			RETURNING id`,
			uuid.New(), date, storeID, createdBy).Scan(&woID); err != nil {
			return 0, 0, err
		}
		orders++
		for _, l := range byStore[storeID] {
			if tag, err := tx.Exec(ctx, `
				INSERT INTO work_order_lines
				  (tenant_id, id, work_order_id, item_id, grade, target_qty, store_id, channel_id)
				-- The channel comes from the store the line is destined for. Without
				-- it the label endpoint refuses the line ("labels are per channel and
				-- store"), so a generated plan could be packed but never labelled.
				SELECT current_tenant(), $1, $2, $3, $4, $5, $6, st.channel_id
				FROM stores st
				WHERE st.tenant_id = current_tenant() AND st.id = $6`,
				uuid.New(), woID, l.ItemID, l.Grade, l.Qty, l.StoreID); err != nil {
				return 0, 0, err
			} else if tag.RowsAffected() == 0 {
				// INSERT ... SELECT FROM stores matches nothing when the store
				// has vanished. Counting it anyway made the response overstate
				// what was created — a number the operator has no way to check.
				return 0, 0, fmt.Errorf("store %s no longer exists", l.StoreID)
			} else {
				created++
			}
		}
	}
	return created, orders, nil
}

// autoGrade names stock that was called grade A without anyone inspecting it.
type autoGrade struct {
	Item string `json:"item"`
	Qty  string `json:"qty"`
}

// autoGradeForPacking moves ungraded stock into A so it can be packed.
//
// The warehouse's rule is that produce which never went through grading is
// treated as good. Expressing that only in the UI would not work: packing
// debits <item>/A, and the ledger refuses to take A out of an account holding
// none — the packer would be handed a task that fails at the last step.
//
// So it is a real movement, posted with its own RefType. It must stay
// distinguishable from a graded assessment for as long as the records exist: a
// grading record carries a person, a yield and often a video, and this carries
// none of those. Filing them under the same name would make it impossible to
// ask later which stock anybody actually looked at.
//
// Moves at most what the day needs. The remainder stays ungraded and available
// to a real grading, which is the only step that can tell A from B.
func autoGradeForPacking(ctx context.Context, tx pgx.Tx, userID, itemID uuid.UUID, want dec.D) (dec.D, error) {
	if !want.IsPositive() {
		return dec.Zero, nil
	}
	ungraded, err := unreservedStock(ctx, tx, itemID, "U")
	if err != nil {
		return dec.Zero, err
	}
	if !ungraded.IsPositive() {
		return dec.Zero, nil
	}
	move := want
	if ungraded.Cmp(want) < 0 {
		move = ungraded
	}
	ref := uuid.New()
	if err := ledger.Post(ctx, tx,
		ledger.Posting{
			Account: ledger.Account{Kind: ledger.StockItem, Key: itemID.String() + "/U"},
			Delta:   move.Neg(), RefType: "auto_grade_for_packing", RefID: ref.String(), CreatedBy: userID,
		},
		ledger.Posting{
			Account: ledger.Account{Kind: ledger.StockItem, Key: itemID.String() + "/A"},
			Delta:   move, RefType: "auto_grade_for_packing", RefID: ref.String(), CreatedBy: userID,
			Meta: map[string]any{"reason": "packed without grading"},
		},
	); err != nil {
		return dec.Zero, err
	}
	return move, nil
}
