package vnd

import (
	"net/http"

	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/modules/bulk"
	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/ledger"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

// bulkImport creates vendors from an XLSX (template headers: Name, Type,
// Phone, Address, GSTIN, Opening Balance), detecting duplicates on
// name+phone against existing vendors AND within the file. Valid rows are
// created, rejected rows are reported with reasons — one transaction, so a
// structural failure creates nothing.
func bulkImport(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		file, err := bulk.File(r)
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, err.Error())
			return
		}
		rows, err := bulk.Rows(file, []string{"name"})
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, err.Error())
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "bulk upload failed")
			return
		}
		defer tx.Rollback(r.Context())

		report := bulk.Report{Rejected: []bulk.RowError{}}
		seen := map[string]bool{} // in-file duplicate detection, name+phone

		for _, row := range rows {
			name := row.Cells["name"]
			vtype := row.Cells["type"]
			phone := row.Cells["phone"]

			if name == "" {
				report.Rejected = append(report.Rejected, bulk.RowError{Row: row.Number, Reason: "name is empty"})
				continue
			}
			if vtype != "farm" {
				vtype = "mandi"
			}
			key := name + "|" + phone
			if seen[key] {
				report.Rejected = append(report.Rejected, bulk.RowError{Row: row.Number, Reason: "duplicate of an earlier row (same name and phone)"})
				continue
			}
			seen[key] = true

			opening := dec.Zero
			if ob := row.Cells["opening balance"]; ob != "" {
				var err error
				if opening, err = dec.New(ob); err != nil {
					report.Rejected = append(report.Rejected, bulk.RowError{Row: row.Number, Reason: "opening balance is not a number"})
					continue
				}
				opening = dec.Money(opening)
			}
			var gstin *string
			if g := row.Cells["gstin"]; g != "" {
				gstin = &g
			}

			id := uuid.New()
			tag, err := tx.Exec(r.Context(), `
				INSERT INTO vendors (tenant_id, id, name, type, phone, address, gstin, opening_balance)
				VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7)
				ON CONFLICT (tenant_id, lower(name), phone) DO NOTHING`,
				id, name, vtype, phone, row.Cells["address"], gstin, opening)
			if err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "bulk upload failed")
				return
			}
			if tag.RowsAffected() == 0 {
				report.Rejected = append(report.Rejected, bulk.RowError{Row: row.Number, Reason: "a vendor with this name and phone already exists"})
				continue
			}
			if !opening.IsZero() {
				if err := ledger.Post(r.Context(), tx, ledger.Posting{
					Account: khataAccount(id), Delta: opening,
					RefType: "opening_balance", RefID: id.String(), CreatedBy: caller.UserID,
				}); err != nil {
					httpapi.WriteError(w, http.StatusInternalServerError, "bulk upload failed")
					return
				}
			}
			report.Created++
		}

		if err := tx.Commit(r.Context()); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "bulk upload failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, report)
	}
}
