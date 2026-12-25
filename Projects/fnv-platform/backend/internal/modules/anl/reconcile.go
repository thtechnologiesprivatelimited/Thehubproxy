package anl

// GRN reconciliation: match a marketplace's Goods Receipt Note against our own
// dispatch, and turn the two files into an insight — how much we could not
// fulfil, how much came back, and the profit or loss on what was sold.
//
// The marketplace GRN carries, per item: its own item code, what it ORDERED
// (Quantity - PO), what it ACCEPTED (Quantity - GRN), the rate it pays us
// (Landing Rate - GRN) and the value of the shortfall (GMV Loss). Our dispatch
// export carries what we actually SENT. Costs come from the Pricing screen —
// our buy cost plus packaging, labour and transit — so the profit is the real
// margin, not just the top line.

import (
	"context"
	"net/http"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/xuri/excelize/v2"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

// RegisterReconcile adds the reconciliation endpoint. Called from Register.
func RegisterReconcile(reg *httpapi.Registrar, d modules.Deps) {
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/reports/reconcile", Module: rbac.ANL, Need: rbac.Read, Handler: reconcile(d)})
}

// itemCost is what one unit of an item costs us and how the marketplace knows it.
type itemCost struct {
	itemID   string
	nameEn   string
	category string
	baseUOM  string
	perUnit  float64 // buy + packaging + labour + transit, per base unit
}

type reconItem struct {
	Code        string  `json:"code"`
	ItemName    string  `json:"itemName"`
	Category    string  `json:"category"`
	Ordered     float64 `json:"ordered"`     // marketplace PO qty
	Sent        float64 `json:"sent"`        // what we dispatched
	Accepted    float64 `json:"accepted"`    // GRN qty
	Unfulfilled float64 `json:"unfulfilled"` // ordered − accepted
	Returned    float64 `json:"returned"`    // sent − accepted
	FillRate    float64 `json:"fillRate"`    // accepted / ordered, %
	LandingRate float64 `json:"landingRate"`
	Revenue     float64 `json:"revenue"`
	Cost        float64 `json:"cost"`
	Profit      float64 `json:"profit"`
	GmvLoss     float64 `json:"gmvLoss"`
	Matched     bool    `json:"matched"` // did we find it in our catalogue?
}

type bucket struct {
	Label    string  `json:"label"`
	Ordered  float64 `json:"ordered"`
	Accepted float64 `json:"accepted"`
	Returned float64 `json:"returned"`
	Revenue  float64 `json:"revenue"`
	Cost     float64 `json:"cost"`
	Profit   float64 `json:"profit"`
	GmvLoss  float64 `json:"gmvLoss"`
}

func reconcile(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseMultipartForm(20 << 20); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "could not read the upload")
			return
		}
		grnRows, err := readSheet(r, "grn")
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "the GRN file could not be read — upload the marketplace .xlsx")
			return
		}
		// The dispatch file is optional: without it we still show fulfilment and
		// P&L, only the "returned" figure needs what we actually sent.
		dispatchRows, _ := readSheet(r, "dispatch")

		grn := parseGRN(grnRows)
		if len(grn) == 0 {
			httpapi.WriteError(w, http.StatusBadRequest, "no item rows found in the GRN file")
			return
		}
		sentByName := parseDispatch(dispatchRows)

		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "reconcile failed")
			return
		}
		defer tx.Rollback(ctx)

		codes := make([]string, 0, len(grn))
		for _, g := range grn {
			codes = append(codes, strings.ToLower(g.code))
		}
		costs, err := loadItemCosts(ctx, tx, codes)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "reconcile failed")
			return
		}

		items := make([]reconItem, 0, len(grn))
		byCat := map[string]*bucket{}
		var tot bucket
		for _, g := range grn {
			c, matched := costs[strings.ToLower(g.code)]
			it := reconItem{
				Code: g.code, ItemName: g.desc, Category: "", Ordered: g.poQty,
				Accepted: g.grnQty, LandingRate: g.landingRate, GmvLoss: g.gmvLoss, Matched: matched,
			}
			if matched {
				it.ItemName = c.nameEn
				it.Category = c.category
			}
			// What we sent: from the dispatch file by name, else assume we sent
			// exactly what was accepted (so returns read as zero, not negative).
			it.Sent = it.Accepted
			if matched {
				if s, ok := sentByName[strings.ToLower(c.nameEn)]; ok {
					it.Sent = s
				}
			}
			it.Unfulfilled = pos(it.Ordered - it.Accepted)
			it.Returned = pos(it.Sent - it.Accepted)
			if it.Ordered > 0 {
				it.FillRate = round2(it.Accepted / it.Ordered * 100)
			}
			it.Revenue = round2(it.Accepted * it.LandingRate)
			if matched {
				it.Cost = round2(it.Sent * c.perUnit)
			}
			it.Profit = round2(it.Revenue - it.Cost)

			cat := it.Category
			if cat == "" {
				cat = "Unmatched"
			}
			b := byCat[cat]
			if b == nil {
				b = &bucket{Label: cat}
				byCat[cat] = b
			}
			addToBucket(b, it)
			addToBucket(&tot, it)
			items = append(items, it)
		}

		cats := make([]bucket, 0, len(byCat))
		for _, b := range byCat {
			cats = append(cats, *b)
		}
		fill := 0.0
		if tot.Ordered > 0 {
			fill = round2(tot.Accepted / tot.Ordered * 100)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"totals": map[string]any{
				"ordered": round2(tot.Ordered), "accepted": round2(tot.Accepted),
				"unfulfilled": round2(pos(tot.Ordered - tot.Accepted)), "returned": round2(tot.Returned),
				"fillRate": fill, "revenue": round2(tot.Revenue), "cost": round2(tot.Cost),
				"profit": round2(tot.Profit), "gmvLoss": round2(tot.GmvLoss),
			},
			"byCategory": cats,
			"items":      items,
		})
	}
}

func addToBucket(b *bucket, it reconItem) {
	b.Ordered += it.Ordered
	b.Accepted += it.Accepted
	b.Returned += it.Returned
	b.Revenue += it.Revenue
	b.Cost += it.Cost
	b.Profit += it.Profit
	b.GmvLoss += it.GmvLoss
}

// readSheet pulls the first worksheet of a named multipart file as rows.
func readSheet(r *http.Request, field string) ([][]string, error) {
	file, _, err := r.FormFile(field)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	f, err := excelize.OpenReader(file)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return f.GetRows(f.GetSheetName(0))
}

type grnLine struct {
	code, desc                       string
	poQty, grnQty, landingRate, gmvLoss float64
}

// parseGRN reads the marketplace GRN. Columns are found by header name, so a
// re-ordered export still parses.
func parseGRN(rows [][]string) []grnLine {
	if len(rows) < 2 {
		return nil
	}
	h := headerIndex(rows[0])
	code := h("item code")
	desc := h("product description")
	po := h("quantity - po")
	grn := h("quantity - grn")
	rate := h("landing rate - grn")
	gmv := h("gmv loss")
	out := []grnLine{}
	for _, row := range rows[1:] {
		c := at(row, code)
		if strings.TrimSpace(c) == "" {
			continue
		}
		out = append(out, grnLine{
			code: strings.TrimSpace(c), desc: at(row, desc),
			poQty: num(at(row, po)), grnQty: num(at(row, grn)),
			landingRate: num(at(row, rate)), gmvLoss: num(at(row, gmv)),
		})
	}
	return out
}

// parseDispatch reads our own dispatch export into sent-qty by lowercased item
// name. Absent columns leave the map empty, which is fine.
func parseDispatch(rows [][]string) map[string]float64 {
	out := map[string]float64{}
	if len(rows) < 2 {
		return out
	}
	h := headerIndex(rows[0])
	item := h("item")
	disp := h("dispatched")
	for _, row := range rows[1:] {
		name := strings.TrimSpace(at(row, item))
		if name == "" {
			continue
		}
		out[strings.ToLower(name)] += num(at(row, disp))
	}
	return out
}

// headerIndex returns a lookup from a header substring to its column index.
func headerIndex(header []string) func(string) int {
	lower := make([]string, len(header))
	for i, h := range header {
		lower[i] = strings.ToLower(strings.TrimSpace(h))
	}
	return func(name string) int {
		for i, h := range lower {
			if strings.Contains(h, name) {
				return i
			}
		}
		return -1
	}
}

func at(row []string, i int) string {
	if i < 0 || i >= len(row) {
		return ""
	}
	return row[i]
}

// num parses a possibly messy numeric cell ("1,044", "76.60", "") to a float.
func num(s string) float64 {
	s = strings.TrimSpace(strings.ReplaceAll(s, ",", ""))
	if s == "" {
		return 0
	}
	f, err := strconv.ParseFloat(s, 64)
	if err != nil {
		return 0
	}
	return f
}

func pos(f float64) float64 {
	if f < 0 {
		return 0
	}
	return f
}

func round2(f float64) float64 {
	return float64(int64(f*100+0.5*sign(f))) / 100
}

func sign(f float64) float64 {
	if f < 0 {
		return -1
	}
	return 1
}

// loadItemCosts resolves each marketplace item code (our channel_code) to our
// item and its per-unit cost: buy cost (the pricing override, else the latest
// purchase rate) plus the packaging, labour and transit costs set on the
// Pricing screen. Keyed by the lowercased channel code.
func loadItemCosts(ctx context.Context, tx pgx.Tx, codes []string) (map[string]itemCost, error) {
	out := map[string]itemCost{}
	if len(codes) == 0 {
		return out, nil
	}
	rows, err := tx.Query(ctx, `
		WITH latest_rate AS (
			SELECT DISTINCT ON (pl.item_id) pl.item_id,
			       CASE WHEN pl.uom = i.base_uom THEN pl.rate ELSE NULL END AS rate
			FROM purchase_lines pl
			JOIN purchases p ON p.tenant_id = pl.tenant_id AND p.id = pl.purchase_id AND p.status = 'active'
			JOIN items i ON i.tenant_id = pl.tenant_id AND i.id = pl.item_id
			WHERE pl.tenant_id = current_tenant()
			ORDER BY pl.item_id, p.purchase_datetime DESC
		)
		SELECT lower(l.channel_code), i.id::text, i.name_en, i.category, i.base_uom,
		       COALESCE(pi.base_price, lr.rate, 0)::float8,
		       COALESCE(pi.packaging_cost, 0)::float8,
		       COALESCE(pi.labour_cost, 0)::float8,
		       COALESCE(pi.transit_cost, 0)::float8
		FROM item_channel_links l
		JOIN items i ON i.tenant_id = l.tenant_id AND i.id = l.item_id
		LEFT JOIN pricing_inputs pi ON pi.tenant_id = l.tenant_id AND pi.link_id = l.id
		LEFT JOIN latest_rate lr ON lr.item_id = l.item_id
		WHERE l.tenant_id = current_tenant() AND lower(l.channel_code) = ANY($1)`, codes)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var code, itemID, name, cat, uom string
		var base, pack, lab, tra float64
		if err := rows.Scan(&code, &itemID, &name, &cat, &uom, &base, &pack, &lab, &tra); err != nil {
			return nil, err
		}
		// First link wins if a code somehow maps twice — the buy cost is the
		// item's, and packaging/labour/transit are the same order of magnitude
		// across a marketplace's links.
		if _, seen := out[code]; !seen {
			out[code] = itemCost{itemID: itemID, nameEn: name, category: cat, baseUOM: uom, perUnit: base + pack + lab + tra}
		}
	}
	return out, rows.Err()
}
