package ind

// The mapping grid: one row per product, one column per channel.
//
// Resolving codes one at a time hides the very thing that tells you two codes
// are one product — the other channel's wording. "Green Chilli" and "Chilli
// Green" are obviously the same thing side by side and completely opaque on
// separate screens. So this view puts every channel that ordered today in its
// own column and pairs the unmapped codes that look like one product, turning a
// list of N codes into roughly N/2 decisions.
//
// Pairing is a PROPOSAL. "French Beans" and "French Beans Cut" share every word
// of the shorter name and are different products; only the person holding the
// file can tell, so nothing here maps anything by itself.

import (
	"net/http"
	"regexp"
	"strings"

	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

// Packaging words and bare numbers carry no product identity — "Yellaki Banana
// 6 pcs" is a banana. Kept in step with the SQL list in suggestFor.
var gridNoise = map[string]bool{
	"pc": true, "pcs": true, "piece": true, "pieces": true, "unit": true,
	"units": true, "nos": true, "pack": true, "packs": true, "packet": true,
	"packets": true, "combo": true, "box": true, "g": true, "gm": true,
	"gms": true, "gram": true, "grams": true, "kg": true, "kgs": true,
	"ml": true, "ltr": true, "and": true, "or": true, "the": true,
	"with": true, "of": true, "for": true, "in": true,
}

var gridWordRe = regexp.MustCompile(`[a-z]+`)

// productWords reduces a marketplace name to the words that identify the
// product, so two channels' wordings can be compared.
func productWords(name string) map[string]bool {
	out := map[string]bool{}
	for _, w := range gridWordRe.FindAllString(strings.ToLower(name), -1) {
		if len(w) > 1 && !gridNoise[w] {
			out[w] = true
		}
	}
	return out
}

// sameProduct applies the rule the suggestions use: one word in common is a
// coincidence unless it is the whole of one side ("Banana" inside "Yellaki
// Banana").
func sameProduct(a, b map[string]bool) bool {
	if len(a) == 0 || len(b) == 0 {
		return false
	}
	shared := 0
	for w := range a {
		if b[w] {
			shared++
		}
	}
	return shared > 1 || shared == len(a) || shared == len(b)
}

type gridCell struct {
	ChannelCode string `json:"channelCode"`
	// Any one open row for this code — resolving it closes all its siblings,
	// so the client does not need the rest.
	QuarantineRowID *uuid.UUID `json:"quarantineRowId"`
	ItemName        string     `json:"itemName"`
	Qty             string     `json:"qty"`
	UOM             string     `json:"uom"`
	// How many order rows this code accounts for — one per store. A code
	// standing for nine rows is nine stores' demand behind one decision.
	Rows int `json:"rows"`
}

type gridRow struct {
	// Stable across refetches so an open editor does not jump rows: the item
	// id when mapped, the first channel code when not.
	Key string `json:"key"`
	// "mapped" once the codes resolve to an item; "unmapped" while they wait.
	Kind     string                `json:"kind"`
	ItemID   *uuid.UUID            `json:"itemId"`
	ItemName string                `json:"itemName"`
	BaseUOM  string                `json:"baseUom"`
	Cells    map[string][]gridCell `json:"cells"`
	// Ranked existing items this unmapped row probably is.
	Suggestions []suggestion `json:"suggestions"`
	// Total demand waiting on this decision, for triage.
	WaitingRows int `json:"waitingRows"`
}

// mappingGrid answers "what did each channel order today, and what is it".
func mappingGrid(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		date := r.URL.Query().Get("date")
		if date == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "date is required")
			return
		}
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "grid failed")
			return
		}
		defer tx.Rollback(ctx)

		channels := []string{}
		chRows, err := tx.Query(ctx, `
			SELECT DISTINCT c.code
			FROM indents i JOIN channels c ON c.tenant_id = i.tenant_id AND c.id = i.channel_id
			WHERE i.tenant_id = current_tenant() AND i.fulfilment_date = $1::date AND i.status = 'active'
			ORDER BY c.code`, date)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "grid failed")
			return
		}
		for chRows.Next() {
			var code string
			if err := chRows.Scan(&code); err != nil {
				chRows.Close()
				httpapi.WriteError(w, http.StatusInternalServerError, "grid failed")
				return
			}
			channels = append(channels, code)
		}
		chRows.Close()

		// Mapped: group by the item, which is what makes the columns line up.
		byItem := map[uuid.UUID]*gridRow{}
		itemOrder := []uuid.UUID{}
		mRows, err := tx.Query(ctx, `
			SELECT pl.item_id, it.name_en,
			       COALESCE(NULLIF(pl.purchase_uom, ''), it.base_uom),
			       c.code, pl.channel_code,
			       trim_scale(SUM(pl.ordered_qty))::text, MIN(pl.uom), COUNT(*)
			FROM po_lines pl
			JOIN pos p     ON p.tenant_id = pl.tenant_id AND p.id = pl.po_id AND p.status = 'active'
			JOIN indents i ON i.tenant_id = pl.tenant_id AND i.id = p.indent_id AND i.status = 'active'
			JOIN channels c ON c.tenant_id = pl.tenant_id AND c.id = i.channel_id
			JOIN items it  ON it.tenant_id = pl.tenant_id AND it.id = pl.item_id
			WHERE pl.tenant_id = current_tenant() AND i.fulfilment_date = $1::date
			GROUP BY pl.item_id, it.name_en, 3, c.code, pl.channel_code
			ORDER BY it.name_en`, date)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "grid failed")
			return
		}
		for mRows.Next() {
			var itemID uuid.UUID
			var name, buyUOM, chCode, code, qty, uom string
			var n int
			if err := mRows.Scan(&itemID, &name, &buyUOM, &chCode, &code, &qty, &uom, &n); err != nil {
				mRows.Close()
				httpapi.WriteError(w, http.StatusInternalServerError, "grid failed")
				return
			}
			row, ok := byItem[itemID]
			if !ok {
				id := itemID
				row = &gridRow{Key: id.String(), Kind: "mapped", ItemID: &id, ItemName: name,
					BaseUOM: buyUOM, Cells: map[string][]gridCell{}, Suggestions: []suggestion{}}
				byItem[itemID] = row
				itemOrder = append(itemOrder, itemID)
			}
			row.Cells[chCode] = append(row.Cells[chCode],
				gridCell{ChannelCode: code, ItemName: name, Qty: qty, UOM: uom, Rows: n})
		}
		mRows.Close()

		// Unmapped: one entry per (channel, code), aggregated over stores.
		type pending struct {
			channel, code, name, qty, uom string
			rowID                         uuid.UUID
			rows                          int
			words                         map[string]bool
		}
		waiting := []pending{}
		qRows, err := tx.Query(ctx, `
			SELECT c.code, q.channel_code, MIN(q.item_name), trim_scale(SUM(q.qty))::text,
			       MIN(q.uom), COUNT(*), MIN(q.id::text)
			FROM quarantine_rows q
			JOIN indents i ON i.tenant_id = q.tenant_id AND i.id = q.indent_id
			JOIN channels c ON c.tenant_id = i.tenant_id AND c.id = i.channel_id
			WHERE q.tenant_id = current_tenant() AND q.status = 'open'
			  AND i.status = 'active' AND i.fulfilment_date = $1::date
			GROUP BY c.code, q.channel_code
			ORDER BY COUNT(*) DESC, MIN(q.item_name)`, date)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "grid failed")
			return
		}
		for qRows.Next() {
			var p pending
			var rid string
			if err := qRows.Scan(&p.channel, &p.code, &p.name, &p.qty, &p.uom, &p.rows, &rid); err != nil {
				qRows.Close()
				httpapi.WriteError(w, http.StatusInternalServerError, "grid failed")
				return
			}
			if id, perr := uuid.Parse(rid); perr == nil {
				p.rowID = id
			}
			p.words = productWords(p.name)
			waiting = append(waiting, p)
		}
		qRows.Close()

		// Cluster the waiting codes that look like one product. Greedy and
		// first-wins, which is enough for a proposal a human confirms.
		used := make([]bool, len(waiting))
		out := make([]gridRow, 0, len(itemOrder)+len(waiting))
		for _, id := range itemOrder {
			out = append(out, *byItem[id])
		}
		for i := range waiting {
			if used[i] {
				continue
			}
			used[i] = true
			row := gridRow{Key: waiting[i].channel + "/" + waiting[i].code, Kind: "unmapped",
				ItemName: waiting[i].name, Cells: map[string][]gridCell{}, Suggestions: []suggestion{}}
			add := func(p pending) {
				id := p.rowID
				row.Cells[p.channel] = append(row.Cells[p.channel],
					gridCell{ChannelCode: p.code, QuarantineRowID: &id, ItemName: p.name,
						Qty: p.qty, UOM: p.uom, Rows: p.rows})
				row.WaitingRows += p.rows
			}
			add(waiting[i])
			for j := i + 1; j < len(waiting); j++ {
				// Only pair ACROSS channels: two codes on one channel are
				// usually two real pack sizes of the same item, and collapsing
				// them here would hide a decision rather than help it.
				if used[j] || waiting[j].channel == waiting[i].channel {
					continue
				}
				if sameProduct(waiting[i].words, waiting[j].words) {
					used[j] = true
					add(waiting[j])
				}
			}
			sg, err := suggestFor(ctx, tx, waiting[i].name)
			if err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "grid failed")
				return
			}
			row.Suggestions = sg
			out = append(out, row)
		}

		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"date": date, "channels": channels, "rows": out,
		})
	}
}
