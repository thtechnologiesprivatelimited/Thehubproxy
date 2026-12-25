package itm

// Warning before a duplicate is created by hand.
//
// FR-ITM-08 already refuses a channel CODE that belongs to another item and
// names the conflict. Nothing did the same for a NAME, so the path that
// actually produced this estate's duplicates — somebody typing "Chilli Green"
// when "Green Chilli" exists — had no guard at all.
//
// It warns rather than blocks. "French Beans" and "French Beans Cut" are
// different products that share every word of the shorter name; refusing the
// second would be worse than the duplicate.

import (
	"net/http"
	"strings"

	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

// productWordsOf mirrors the grid's tokenizer. Kept here rather than imported
// because itm must not depend on ind; the two are tested against the same
// wordings so a change to one that breaks the other shows up as a test failure.
func productWordsOf(name string) map[string]bool {
	noise := map[string]bool{
		"pc": true, "pcs": true, "piece": true, "pieces": true, "unit": true,
		"units": true, "nos": true, "pack": true, "packs": true, "packet": true,
		"packets": true, "combo": true, "box": true, "g": true, "gm": true,
		"gms": true, "gram": true, "grams": true, "kg": true, "kgs": true,
		"ml": true, "ltr": true, "and": true, "or": true, "the": true,
		"with": true, "of": true, "for": true, "in": true,
	}
	out := map[string]bool{}
	for _, w := range strings.FieldsFunc(strings.ToLower(name), func(r rune) bool {
		return r < 'a' || r > 'z'
	}) {
		if len(w) > 1 && !noise[w] {
			out[w] = true
		}
	}
	return out
}

func similarItems(d modules.Deps) http.HandlerFunc {
	type hit struct {
		ItemID      uuid.UUID `json:"itemId"`
		NameEn      string    `json:"nameEn"`
		ProductCode string    `json:"productCode"`
		BaseUOM     string    `json:"baseUom"`
		Reason      string    `json:"reason"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		name := strings.TrimSpace(r.URL.Query().Get("name"))
		if name == "" {
			httpapi.WriteJSON(w, http.StatusOK, map[string]any{"items": []hit{}})
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "similar lookup failed")
			return
		}
		defer tx.Rollback(r.Context())

		rows, err := tx.Query(r.Context(), `
			SELECT id, name_en, product_code, base_uom FROM items
			WHERE tenant_id = current_tenant() AND status = 'active'`)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "similar lookup failed")
			return
		}
		defer rows.Close()

		want := productWordsOf(name)
		out := []hit{}
		for rows.Next() {
			var h hit
			if err := rows.Scan(&h.ItemID, &h.NameEn, &h.ProductCode, &h.BaseUOM); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "similar lookup failed")
				return
			}
			got := productWordsOf(h.NameEn)
			shared := 0
			for word := range want {
				if got[word] {
					shared++
				}
			}
			switch {
			case len(want) == 0 || len(got) == 0 || shared == 0:
				continue
			case shared == len(want) && shared == len(got):
				h.Reason = "same words, different order"
			case shared == len(want) || shared == len(got):
				h.Reason = "one name contains every word of the other"
			case shared > 1:
				h.Reason = "shares wording"
			default:
				continue
			}
			out = append(out, h)
			if len(out) == 5 {
				break
			}
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"items": out})
	}
}
