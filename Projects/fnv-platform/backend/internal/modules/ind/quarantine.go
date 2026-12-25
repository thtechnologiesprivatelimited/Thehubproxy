package ind

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"sort"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/modules/pur"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
	uompkg "github.com/netsphere/fnv-platform/backend/internal/platform/uom"
)

// suggestion is a candidate master item for an unmatched row (ADR 0007 stage 3).
type suggestion struct {
	ItemID  uuid.UUID `json:"itemId"`
	NameEn  string    `json:"nameEn"`
	BaseUOM string    `json:"baseUom"`
	// A Cut & Process basket, not a plain item. Mapping the code here routes the
	// order to Cut & Process and explodes it into component demand on the buying
	// list — so the operator is told, and does not create a duplicate item.
	IsRecipe bool `json:"isRecipe"`
	// Why this item is being offered — shown to the operator so they can judge
	// it rather than trust a score they cannot see.
	Reason string `json:"reason"`
	// Whether this is safe to accept in one click.
	//
	// False when the existing item is BROADER than the imported name — "Mango"
	// offered for "Kesar Mango", "Banana" for "Baby Robusta Banana". Those share
	// every word of the existing item, which used to read as a confident match
	// and collapsed five mango varieties into one line with one price and one
	// stock pool. The qualifier the import carries is the whole point of the
	// distinction, so it needs a deliberate decision, not a green button.
	Confident bool `json:"confident"`
	// The words the imported name has that this item does not — the qualifier
	// that makes them different products, named so the operator sees it.
	ExtraWords []string `json:"extraWords,omitempty"`
}

// suggestFor ranks existing items that the unmatched name probably means.
//
// Word SET, not string distance: every duplicate pair this codebase has
// actually produced differs only in word order — "Mango Langra"/"Langra Mango",
// "Green Chilli"/"Chilli Green", "Peeled Garlic"/"Garlic Peeled". Edit distance
// scores those as far apart while rating "Sweet Lime"/"Sweet Potato" as close,
// which is exactly backwards.
//
// Two filters keep it honest, both learned from running it over the real
// backlog. Packaging noise is stripped, or "Yellaki Banana 6 pcs" carries the
// junk words "6" and "pcs" and out-ranks plain "Banana". And a single shared
// word is not a match — without that, "Capsicum Red And Yellow" was offered for
// "Washington Red Delicious Apple" on the strength of the word "red".
//
// Suggestions are never auto-applied. "French Beans" and "French Beans Cut"
// share every word of the shorter name and are different products; only the
// person holding the file can tell.
// cutWords mark a name as a cut/processed product — a Cut & Process basket
// rather than plain produce. Matched as whole words so "cutlet" or a variety
// called "Sliced-something" that is not processed does not trip it; "chaat" and
// "mix" are the assembled ready-boxes ("Fruit Chaat Box", "Pulao Veggie Mix").
var cutWords = map[string]bool{
	"cut": true, "cuts": true, "diced": true, "dice": true, "cubes": true, "cubed": true,
	"sliced": true, "slices": true, "shredded": true, "grated": true, "chopped": true,
	"florets": true, "floret": true, "peeled": true, "chunks": true, "chunk": true,
	"strips": true, "julienne": true, "chaat": true, "mix": true, "veggie": true,
}

// isCutName reports whether the name carries a cut/processed signal.
func isCutName(name string) bool {
	for _, w := range strings.FieldsFunc(strings.ToLower(name), func(r rune) bool {
		return !(r >= 'a' && r <= 'z')
	}) {
		if cutWords[w] {
			return true
		}
	}
	return false
}

func suggestFor(ctx context.Context, tx pgx.Tx, itemName string) ([]suggestion, error) {
	name := strings.TrimSpace(itemName)
	if name == "" {
		return []suggestion{}, nil
	}
	// A cut/processed name ("Bitter Gourd - Cut", "Broccoli Florets", "Peeled
	// Garlic", "Lady Finger Diced") is almost always a Cut & Process basket, not
	// a plain item. There is no category on an unmatched row to key off, so the
	// signal is the name itself; when it is present, basket candidates are ranked
	// to the top so the operator maps the code to the basket rather than making a
	// duplicate plain item.
	cutLike := isCutName(name)
	rows, err := tx.Query(ctx, `
		WITH noise AS (
			SELECT ARRAY['pc','pcs','piece','pieces','unit','units','nos','pack','packs',
			             'packet','packets','combo','box','g','gm','gms','gram','grams',
			             'kg','kgs','ml','ltr','and','or','the','with','of','for','in'] AS words
		),
		words_of AS (
			SELECT $1::text AS src
		),
		target AS (
			SELECT ARRAY(
				SELECT DISTINCT w
				FROM words_of, unnest(string_to_array(
					lower(regexp_replace(words_of.src, '[^a-zA-Z ]', ' ', 'g')), ' ')) w, noise
				WHERE length(w) > 1 AND NOT (w = ANY (noise.words))
			) AS words
		),
		cand AS (
			SELECT i.id, i.name_en, i.base_uom, i.is_recipe,
			       ARRAY(
			           SELECT DISTINCT w
			           FROM unnest(string_to_array(
			               lower(regexp_replace(i.name_en, '[^a-zA-Z ]', ' ', 'g')), ' ')) w, noise
			           WHERE length(w) > 1 AND NOT (w = ANY (noise.words))
			       ) AS words
			FROM items i
			WHERE i.tenant_id = current_tenant() AND i.status = 'active'
		),
		scored AS (
			SELECT c.id, c.name_en, c.base_uom, c.is_recipe,
			       cardinality(ARRAY(SELECT unnest(c.words) INTERSECT SELECT unnest(t.words))) AS shared,
			       cardinality(c.words) AS cand_words,
			       cardinality(t.words) AS target_words
			FROM cand c, target t
			WHERE cardinality(t.words) > 0 AND cardinality(c.words) > 0
		)
		SELECT id, name_en, base_uom, is_recipe, shared, cand_words, target_words
		FROM scored
		-- One word in common is a coincidence unless it is the whole of one
		-- side ("Banana" inside "Yellaki Banana").
		WHERE shared > 0
		  AND (shared > 1 OR shared = cand_words OR shared = target_words)
		-- Rank by KIND of match first, not by overlap size. A broader item
		-- (every one of its words appears in a more specific imported name)
		-- must never outrank a true match, however many words it shares.
		-- A cut/processed name ranks baskets first ($2): the operator maps the
		-- code to the Cut & Process basket instead of onboarding a duplicate.
		ORDER BY (CASE WHEN $2 AND is_recipe THEN 0 ELSE 1 END),
		         CASE
		           WHEN shared = cand_words AND shared = target_words THEN 0
		           WHEN shared = target_words THEN 1
		           WHEN shared = cand_words THEN 3
		           ELSE 2
		         END,
		         shared DESC,
		         abs(cand_words - target_words),
		         name_en
		LIMIT 5`, name, cutLike)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []suggestion{}
	for rows.Next() {
		var sg suggestion
		var shared, candWords, targetWords int
		if err := rows.Scan(&sg.ItemID, &sg.NameEn, &sg.BaseUOM, &sg.IsRecipe, &shared, &candWords, &targetWords); err != nil {
			return nil, err
		}
		switch {
		case shared == candWords && shared == targetWords:
			sg.Reason = "same words, different order"
			sg.Confident = true
		case shared == targetWords:
			sg.Reason = "contains every word of the imported name"
			sg.Confident = true
		case shared == candWords:
			// The import is MORE specific than this item. Naming the extra
			// words turns a vague "looks similar" into the actual question:
			// is Kesar Mango the same product as Mango?
			sg.ExtraWords = extraWords(name, sg.NameEn)
			sg.Reason = "broader item — the imported name also says " +
				strings.Join(sg.ExtraWords, ", ") + ", which may be a different product"
			sg.Confident = false
		default:
			sg.Reason = "shares " + strconv.Itoa(shared) + " words"
			sg.Confident = false
		}
		out = append(out, sg)
	}
	return out, rows.Err()
}

// extraWords lists the words the imported name carries that the candidate item
// does not — the qualifier that makes them different products.
func extraWords(imported, candidate string) []string {
	// productWords already returns a set.
	have := productWords(candidate)
	out := []string{}
	for w := range productWords(imported) {
		if !have[w] {
			out = append(out, w)
		}
	}
	sort.Strings(out) // stable message text
	return out
}

func listQuarantine(d modules.Deps) http.HandlerFunc {
	type row struct {
		ID          uuid.UUID    `json:"id"`
		ChannelCode string       `json:"channelCode"`
		ItemName    string       `json:"itemName"`
		StoreCode   string       `json:"storeCode"`
		Qty         string       `json:"qty"`
		UOM         string       `json:"uom"`
		Status      string       `json:"status"`
		Suggestions []suggestion `json:"suggestions"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		indentID, err := uuid.Parse(chi.URLParam(r, "indentID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid indent id")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "quarantine list failed")
			return
		}
		defer tx.Rollback(r.Context())

		rows, err := tx.Query(r.Context(), `
			SELECT q.id, q.channel_code, q.item_name, s.store_code, trim_scale(q.qty)::text, q.uom, q.status
			FROM quarantine_rows q
			JOIN stores s ON s.tenant_id = q.tenant_id AND s.id = q.store_id
			WHERE q.tenant_id = current_tenant() AND q.indent_id = $1
			ORDER BY q.status DESC, q.channel_code`, indentID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "quarantine list failed")
			return
		}
		defer rows.Close()
		out := []row{}
		for rows.Next() {
			var q row
			if err := rows.Scan(&q.ID, &q.ChannelCode, &q.ItemName, &q.StoreCode, &q.Qty, &q.UOM, &q.Status); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "quarantine list failed")
				return
			}
			out = append(out, q)
		}
		rows.Close()

		// Suggestions per DISTINCT name: one unknown SKU usually arrives as one
		// row per store, and ranking the same name 40 times helps nobody.
		byName := map[string][]suggestion{}
		for i := range out {
			if out[i].Status != "open" {
				continue
			}
			key := strings.ToLower(strings.TrimSpace(out[i].ItemName))
			if _, done := byName[key]; !done {
				sg, err := suggestFor(r.Context(), tx, out[i].ItemName)
				if err != nil {
					httpapi.WriteError(w, http.StatusInternalServerError, "quarantine list failed")
					return
				}
				byName[key] = sg
			}
			out[i].Suggestions = byName[key]
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"rows": out})
	}
}

// resolveQuarantine maps an unmatched code to an existing item (creating the
// channel link so it is remembered forever) or creates a new item inline; the
// row joins the day requirement automatically (FR-IND-06).
func resolveQuarantine(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		rowID, err := uuid.Parse(chi.URLParam(r, "rowID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid row id")
			return
		}
		var req struct {
			ItemID  *uuid.UUID `json:"itemId"`
			NewItem *struct {
				ProductCode string `json:"productCode"`
				NameEn      string `json:"nameEn"`
				NameHi      string `json:"nameHi"`
				Category    string `json:"category"`
				// The unit the item is STOCKED in — a different question from
				// PurchaseUOM below, which is how this one channel buys it.
				// Empty keeps the column default of kg.
				//
				// This screen used to omit it, so every item born here was a
				// kilogram item however the goods are actually traded — and the
				// base unit cannot be changed once anything is denominated in
				// it. A distributor buying dragon fruit by the piece got a
				// kilogram item and no way back but a second item and a merge.
				BaseUOM string `json:"baseUom"`
			} `json:"newItem"`
			// How much of the chosen purchase unit one ordered pack is. Named
			// PackKg for the clients that predate multi-unit items; it is
			// simply "per pack", in whatever unit PurchaseUOM names.
			PackKg *float64 `json:"packKg"`
			// ADR 0007 rev 2. Which unit this channel's SKU should be BOUGHT in.
			// The operator picks it when mapping, because the file cannot say:
			// Blinkit sends "1 unit (2 kg)" for the pack Flipkart calls
			// "1 unit". Empty means the item's own base unit, which is the
			// single-unit case and stays the default.
			PurchaseUOM string `json:"purchaseUom"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || (req.ItemID == nil && req.NewItem == nil) {
			httpapi.WriteError(w, http.StatusBadRequest, "provide itemId or newItem")
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "resolution failed")
			return
		}
		defer tx.Rollback(ctx)

		// Load the open row with its indent's channel.
		var indentID, storeID, channelID uuid.UUID
		var channelCode, itemName, uom string
		var qty, rate *string
		err = tx.QueryRow(ctx, `
			SELECT q.indent_id, q.store_id, i.channel_id, q.channel_code, q.item_name,
			       trim_scale(q.qty)::text, q.uom, trim_scale(q.rate)::text
			FROM quarantine_rows q
			JOIN indents i ON i.tenant_id = q.tenant_id AND i.id = q.indent_id
			WHERE q.tenant_id = current_tenant() AND q.id = $1 AND q.status = 'open'`,
			rowID).Scan(&indentID, &storeID, &channelID, &channelCode, &itemName, &qty, &uom, &rate)
		if err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "open quarantine row not found")
			return
		}

		itemID := uuid.Nil
		if req.NewItem != nil {
			if req.NewItem.ProductCode == "" || req.NewItem.NameEn == "" {
				httpapi.WriteError(w, http.StatusBadRequest, "newItem needs productCode and nameEn")
				return
			}
			category := req.NewItem.Category
			if category == "" {
				category = "Vegetable"
			}
			baseUOM := strings.TrimSpace(req.NewItem.BaseUOM)
			if baseUOM == "" {
				baseUOM = "kg"
			}
			itemID = uuid.New()
			tag, err := tx.Exec(ctx, `
				INSERT INTO items (tenant_id, id, product_code, name_en, name_hi, category, base_uom)
				VALUES (current_tenant(), $1, $2, $3, $4, $5, $6)
				ON CONFLICT (tenant_id, product_code) DO NOTHING`,
				itemID, req.NewItem.ProductCode, req.NewItem.NameEn, req.NewItem.NameHi, category, baseUOM)
			if err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "resolution failed")
				return
			}
			if tag.RowsAffected() == 0 {
				httpapi.WriteError(w, http.StatusConflict, "an item with this product code already exists; map to it instead")
				return
			}
		} else {
			itemID = *req.ItemID
		}

		// The unit choice is validated here rather than trusted: an unknown
		// value would silently create a buy line nobody groups with anything.
		if req.PurchaseUOM != "" && !uompkg.IsBuyUnit(req.PurchaseUOM) {
			httpapi.WriteError(w, http.StatusBadRequest,
				"purchaseUom must be a weight (kg, gram) or a counted unit (piece, pack, dozen, bunch, crate, tray, box, punnet)")
			return
		}
		var linkUOM *string
		if req.PurchaseUOM != "" {
			linkUOM = &req.PurchaseUOM
		}

		// Create the channel link so this code is remembered forever, carrying
		// the unit this SKU is bought in.
		tag, err := tx.Exec(ctx, `
			INSERT INTO item_channel_links (tenant_id, id, item_id, channel_id, channel_code, channel_name, purchase_uom, pack_qty)
			VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7::numeric)
			ON CONFLICT (tenant_id, channel_id, channel_code) DO NOTHING`,
			uuid.New(), itemID, channelID, channelCode, itemName, linkUOM, req.PackKg)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "resolution failed")
			return
		}
		movedFrom := ""
		if tag.RowsAffected() == 0 {
			// Something already holds the code. A retired item is made to give
			// it up; a live one keeps it and is named in the error. See
			// relink.go for why this is not simply a conflict.
			rl, err := ClaimChannelCode(ctx, tx, channelID, channelCode, itemID, linkUOM, req.PackKg, caller.UserID)
			var held *CodeHeldError
			switch {
			case errors.As(err, &held):
				httpapi.WriteError(w, http.StatusConflict, held.Error())
				return
			case err != nil:
				httpapi.WriteError(w, http.StatusInternalServerError, "resolution failed")
				return
			}
			movedFrom = rl.MovedFrom
		}

		// Materialize the po_line: convert to base UOM now that the item is known.
		var baseUOM string
		var conversions []byte
		var crateKgPtr *decD
		if err := tx.QueryRow(ctx, `
			SELECT base_uom, uom_conversions, crate_kg FROM items
			WHERE tenant_id = current_tenant() AND id = $1`, itemID).Scan(&baseUOM, &conversions, &crateKgPtr); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "item not found")
			return
		}
		qtyD := mustDec(qty)
		// The unit the demand lands in: the operator's choice when they made
		// one, otherwise the item's own.
		buyUOM := baseUOM
		if req.PurchaseUOM != "" {
			buyUOM = req.PurchaseUOM
		}
		// Buying in a unit that is not the item's own REQUIRES the per-pack
		// figure, because only the operator knows it. The item's UOM map is
		// denominated in the base unit, so without this the quantity would be
		// converted into kilos and then labelled "piece" — a buy line whose
		// number means neither unit, which is worse than refusing.
		if buyUOM != baseUOM && (req.PackKg == nil || *req.PackKg <= 0) {
			httpapi.WriteError(w, http.StatusBadRequest,
				"buying this in "+buyUOM+" needs the pack size — enter how many "+buyUOM+
					" one \""+uom+"\" is")
			return
		}
		// And a pack of countable things is a whole number of them. Entering a
		// WEIGHT here against a piece-counted item multiplied every order by it:
		// 155 g turned 57 avocados into 8.835, silently.
		if req.PackKg != nil && *req.PackKg > 0 && isCountedUnit(buyUOM) &&
			*req.PackKg != math.Trunc(*req.PackKg) {
			httpapi.WriteError(w, http.StatusBadRequest,
				fmt.Sprintf("one \"%s\" cannot be %g %s — a count has to be whole. "+
					"If you meant a weight, it belongs in the item's nominal pack weight",
					uom, *req.PackKg, buyUOM))
			return
		}
		baseQty, ok := toBase(qtyD, uom, baseUOM, conversions, crateKgPtr)
		// A pack size the operator typed is authoritative AND is expressed in
		// the unit they chose, so it converts directly. Running it through the
		// item's UOM map would be wrong whenever the two differ — that map is
		// denominated in the item's base unit, not in this SKU's buy unit.
		if req.PackKg != nil && *req.PackKg > 0 {
			if f, ferr := dec.New(strconv.FormatFloat(*req.PackKg, 'f', -1, 64)); ferr == nil && f.IsPositive() {
				baseQty, ok = dec.Qty(qtyD.Mul(f)), true
			}
		}
		if !ok {
			// The item has no conversion for the UOM this row arrived with. The
			// marketplace has usually already stated the pack in the UOM itself
			// — the weight for a kg item ("100gm", "3Units(350-380g)"), the
			// count for a piece item ("3unit") — so learn it once and store it.
			// Otherwise resolving is impossible for any row whose UOM is not
			// already the base unit, which is most of them.
			packQty, derived := packFor(baseUOM, uom)
			// An explicit pack size always wins: the operator has the pack in
			// front of them, the parser only has the marketplace's wording.
			if req.PackKg != nil && *req.PackKg > 0 {
				packQty, derived = *req.PackKg, true
			}
			if !derived {
				unit := baseUOM
				if unit == "" {
					unit = "kg"
				}
				httpapi.WriteError(w, http.StatusBadRequest,
					"\""+uom+"\" does not say how much one pack is — enter how many "+unit+
						" one \""+uom+"\" pack is")
				return
			}
			if _, err := tx.Exec(ctx, `
				UPDATE items
				SET uom_conversions = uom_conversions || jsonb_build_object($2::text, $3::numeric)
				WHERE tenant_id = current_tenant() AND id = $1`, itemID, NormalizeUOM(uom), packQty); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "resolution failed")
				return
			}
			if err := tx.QueryRow(ctx, `
				SELECT uom_conversions FROM items
				WHERE tenant_id = current_tenant() AND id = $1`, itemID).Scan(&conversions); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "resolution failed")
				return
			}
			baseQty, ok = toBase(qtyD, uom, baseUOM, conversions, crateKgPtr)
			if !ok {
				httpapi.WriteError(w, http.StatusBadRequest, "unknown UOM "+uom+" for the chosen item")
				return
			}
		}

		// The row the operator was looking at, then every sibling carrying the
		// same code — see adoptQuarantinedDemand for why a decision is about a
		// code and not a row.
		var poID uuid.UUID
		if err := tx.QueryRow(ctx, `
			SELECT id FROM pos WHERE tenant_id = current_tenant() AND indent_id = $1 AND store_id = $2`,
			indentID, storeID).Scan(&poID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "resolution failed")
			return
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO po_lines (tenant_id, id, po_id, item_id, channel_code, ordered_qty, uom, base_qty, rate, purchase_uom)
			VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8::numeric, $9)`,
			uuid.New(), poID, itemID, channelCode, qtyD, uom, baseQty, rate, buyUOM); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "resolution failed")
			return
		}
		if _, err := tx.Exec(ctx, `
			UPDATE quarantine_rows SET status = 'resolved', resolved_item_id = $2, resolved_by = $3, resolved_at = now()
			WHERE tenant_id = current_tenant() AND id = $1`, rowID, itemID, caller.UserID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "resolution failed")
			return
		}

		// An explicit pack size is a property of the SKU, not of this row's
		// wording, so it carries to every sibling — which is what the link's
		// pack_qty will do on the next import anyway. Without one, only rows
		// worded the same way can safely inherit the ratio.
		perPack := dec.Zero
		if req.PackKg != nil && *req.PackKg > 0 {
			if f, ferr := dec.New(strconv.FormatFloat(*req.PackKg, 'f', -1, 64)); ferr == nil {
				perPack = f
			}
		}
		adopted, err := adoptQuarantinedDemand(ctx, tx, channelID, channelCode, itemID,
			buyUOM, perPack, uom, &rowID, caller.UserID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "resolution failed")
			return
		}
		var planDay string
		if err := tx.QueryRow(ctx, `SELECT fulfilment_date::text FROM indents
			WHERE tenant_id = current_tenant() AND id = $1`, indentID).Scan(&planDay); err == nil {
			adopted.Days[planDay] = true
		}
		resolved := adopted.Rows + 1
		planDays := adopted.Days

		if err := audit.Record(ctx, tx, caller.UserID, "quarantine.resolved", "quarantine_row", rowID.String(),
			map[string]any{"channelCode": channelCode},
			map[string]any{"itemId": itemID}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "resolution failed")
			return
		}
		// Resolved rows become new demand, so refresh the buying list here —
		// otherwise a supervisor who onboarded a code would still have to press
		// "generate" for it to appear, which is the manual step we are removing.
		// EVERY day touched, not just the row that was clicked: the siblings
		// span dates, and rebuilding one would leave the others short with
		// nothing on screen to say so.
		for day := range planDays {
			if _, _, err := pur.GeneratePlanTx(ctx, tx, day); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "resolved but building the buying list failed")
				return
			}
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "resolution failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"itemId": itemID, "rowsResolved": resolved, "daysRebuilt": len(planDays),
			// Taking a code off a retired item is a change to THAT item too, so
			// the screen says whose it was rather than letting it happen
			// invisibly.
			"movedFrom": movedFrom,
		})
	}
}

// isCountedUnit says whether a unit names things you count rather than weigh.
// Mirrors itm.validatePackSize; duplicated rather than imported because ind
// must not depend on itm, and the list is three words that have not moved.
func isCountedUnit(u string) bool {
	switch strings.ToLower(strings.TrimSpace(u)) {
	case "piece", "pieces", "unit", "units", "dozen", "bunch", "pack", "packs":
		return true
	}
	return false
}
