package itm

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/modules/bulk"
	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

// bulkImport creates items from an XLSX per the downloadable template
// (FR-ITM-13). Headers: Product Code, Name EN, Name HI, Category, Base UOM,
// Buffer %, Crate Kg, Aliases (comma-separated). Rejected rows are reported
// with row numbers and reasons; no partial rows are created.
func bulkImport(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		file, err := bulk.File(r)
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, err.Error())
			return
		}
		rows, err := bulk.Rows(file, []string{"product code", "name en"})
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, err.Error())
			return
		}

		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "bulk import failed")
			return
		}
		defer tx.Rollback(r.Context())

		report := bulk.Report{Rejected: []bulk.RowError{}}
		seenCodes := map[string]bool{}
		seenAliases := map[string]bool{}

		// Category allow-list (FR-ITM-13 rejects a "bad category"). The rule
		// lives in KnownCategories so the importer and the item form cannot
		// disagree about what a valid category is — they used to.
		allowedCategories, err := KnownCategories(r.Context(), tx)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "bulk import failed")
			return
		}
		knownCategories := SortedCategories(allowedCategories)

		for _, row := range rows {
			code := row.Cells["product code"]
			nameEn := row.Cells["name en"]
			if code == "" || nameEn == "" {
				report.Rejected = append(report.Rejected, bulk.RowError{Row: row.Number, Reason: "product code and name en are required"})
				continue
			}
			if seenCodes[code] {
				report.Rejected = append(report.Rejected, bulk.RowError{Row: row.Number, Reason: "duplicate product code within the file"})
				continue
			}
			category := row.Cells["category"]
			if category == "" {
				category = "Vegetable"
			}
			if canonical, ok := allowedCategories[strings.ToLower(category)]; ok {
				// Normalise to the stored spelling so imports don't fork "Fruit"/"fruit".
				category = canonical
			} else {
				report.Rejected = append(report.Rejected, bulk.RowError{
					Row:    row.Number,
					Reason: "unknown category " + strconv.Quote(category) + "; known categories: " + strings.Join(knownCategories, ", "),
				})
				continue
			}
			baseUOM := row.Cells["base uom"]
			if baseUOM == "" {
				baseUOM = "kg"
			}
			// An empty Buffer % cell inherits the tenant default; see createItem.
			var buffer *string
			if b := row.Cells["buffer %"]; b != "" {
				if _, err := dec.New(b); err != nil {
					report.Rejected = append(report.Rejected, bulk.RowError{Row: row.Number, Reason: "buffer % is not a number"})
					continue
				}
				buffer = &b
			}
			var crateKg *string
			if c := row.Cells["crate kg"]; c != "" {
				if _, err := dec.New(c); err != nil {
					report.Rejected = append(report.Rejected, bulk.RowError{Row: row.Number, Reason: "crate kg is not a number"})
					continue
				}
				crateKg = &c
			}
			aliases := ParseAliases(row.Cells["aliases"])
			duplicateAlias := ""
			for _, a := range aliases {
				if seenAliases[a] {
					duplicateAlias = a
					break
				}
			}
			if duplicateAlias != "" {
				report.Rejected = append(report.Rejected, bulk.RowError{Row: row.Number, Reason: "alias " + duplicateAlias + " duplicates an earlier row"})
				continue
			}

			id := uuid.New()
			tag, err := tx.Exec(r.Context(), `
				INSERT INTO items (tenant_id, id, product_code, name_en, name_hi, category, base_uom, buffer_pct, crate_kg)
				VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7::numeric, $8::numeric)
				ON CONFLICT (tenant_id, product_code) DO NOTHING`,
				id, code, nameEn, row.Cells["name hi"], category, baseUOM, buffer, crateKg)
			if err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "bulk import failed")
				return
			}
			if tag.RowsAffected() == 0 {
				report.Rejected = append(report.Rejected, bulk.RowError{Row: row.Number, Reason: "an item with product code " + code + " already exists"})
				continue
			}
			aliasConflict := false
			for _, alias := range aliases {
				tag, err := tx.Exec(r.Context(), `
					INSERT INTO item_aliases (tenant_id, id, item_id, alias)
					VALUES (current_tenant(), $1, $2, $3)
					ON CONFLICT (tenant_id, alias) DO NOTHING`,
					uuid.New(), id, alias)
				if err != nil {
					httpapi.WriteError(w, http.StatusInternalServerError, "bulk import failed")
					return
				}
				if tag.RowsAffected() == 0 {
					// Alias owned by an existing item: reject the whole row and
					// remove the item so no partial garbage remains.
					if _, err := tx.Exec(r.Context(), `DELETE FROM items WHERE id = $1`, id); err != nil {
						httpapi.WriteError(w, http.StatusInternalServerError, "bulk import failed")
						return
					}
					report.Rejected = append(report.Rejected, bulk.RowError{Row: row.Number, Reason: "alias " + alias + " already belongs to another item"})
					aliasConflict = true
					break
				}
			}
			if aliasConflict {
				continue
			}
			seenCodes[code] = true
			for _, a := range aliases {
				seenAliases[a] = true
			}
			report.Created++
		}

		if err := tx.Commit(r.Context()); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "bulk import failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, report)
	}
}
