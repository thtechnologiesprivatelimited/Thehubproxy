// Package vnd implements M3: the vendor (purchasing party) master and the
// khata. Every money movement posts through the kernel ledger engine
// (kind vendor_khata), so the balance formula of FR-VND-05 holds by
// construction: opening + credits - payments - debit adjustments, exactly.
package vnd

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/xuri/excelize/v2"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/ledger"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

type Vendor struct {
	ID             uuid.UUID `json:"id"`
	Name           string    `json:"name"`
	Type           string    `json:"type"`
	Phone          string    `json:"phone"`
	Address        string    `json:"address"`
	GSTIN          *string   `json:"gstin"`
	OpeningBalance string    `json:"openingBalance"`
	Status         string    `json:"status"`
	Balance        string    `json:"balance"`
	// How many items this vendor supplies (item_vendors). Drives the badge that
	// opens the bulk assignment screen.
	ItemCount int `json:"itemCount"`
}

func Register(reg *httpapi.Registrar, d modules.Deps) {
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/vendors", Module: rbac.VND, Need: rbac.Read, Handler: listVendors(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/vendors", Module: rbac.VND, Need: rbac.Write, Handler: createVendor(d)})
	// A buyer at the mandi meets a new supplier who is not yet in the book, and
	// cannot reach the admin to add them. This adds a MINIMAL vendor (name +
	// phone) from the buying flow, gated on PUR write — the buyer's own
	// permission — not VND write, which only the admin holds. No opening balance
	// and no GSTIN: those are the accountant's to fill in later; the point here
	// is only to let the purchase be recorded against a real supplier instead of
	// a wrong one. Same INSERT and uniqueness guard as createVendor.
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/purchases/quick-vendor", Module: rbac.PUR, Need: rbac.Write, Handler: quickCreateVendor(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/vendors/bulk-import", Module: rbac.VND, Need: rbac.Write, Handler: bulkImport(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPatch, Pattern: "/vendors/{vendorID}", Module: rbac.VND, Need: rbac.Write, Handler: updateVendor(d)})
	reg.Handle(httpapi.Route{Method: http.MethodDelete, Pattern: "/vendors/{vendorID}", Module: rbac.VND, Need: rbac.Full, Handler: deleteVendor(d)})
	// Request #4: curate which vendors supply an item. The list is seeded from
	// purchase history, so these edit an existing set rather than start one.
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/items/{itemID}/vendors", Module: rbac.VND, Need: rbac.Read, Handler: listItemVendors(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/items/{itemID}/vendors", Module: rbac.VND, Need: rbac.Write, Handler: linkItemVendor(d)})
	reg.Handle(httpapi.Route{Method: http.MethodDelete, Pattern: "/items/{itemID}/vendors/{vendorID}", Module: rbac.VND, Need: rbac.Write, Handler: unlinkItemVendor(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/vendors/{vendorID}/khata", Module: rbac.VND, Need: rbac.Read, Handler: khataBook(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/vendors/{vendorID}/payments", Module: rbac.VND, Need: rbac.Write, Handler: recordPayment(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/vendors/{vendorID}/adjustments", Module: rbac.VND, Need: rbac.Write, Handler: recordAdjustment(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/khata/outstanding", Module: rbac.VND, Need: rbac.Read, Handler: outstanding(d)})
	// Paying for goods bought on khata. Read is Supervisor-visible so the queue
	// can be watched; RELEASING is VND Full — the Admin's, which is the client's
	// rule that money leaves only after somebody has seen the goods.
	// The items a vendor supplies, from the vendor's side — the same
	// item_vendors set the item screen edits, read the other way so one trader
	// can be set up in one pass. See vendoritems.go.
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/vendors/{vendorID}/items", Module: rbac.VND, Need: rbac.Read, Handler: listVendorItems(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/vendors/{vendorID}/items", Module: rbac.VND, Need: rbac.Write, Handler: setVendorItems(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/payables", Module: rbac.VND, Need: rbac.Read, Handler: listPayables(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/purchases/{purchaseID}/release-payment", Module: rbac.VND, Need: rbac.Full, Handler: releasePayment(d)})
}

func khataAccount(vendorID uuid.UUID) ledger.Account {
	return ledger.Account{Kind: ledger.VendorKhata, Key: vendorID.String()}
}

// wantsXLSX / writeXLSX mirror anl's report export: same ?export=xlsx query,
// same single-sheet workbook where each cell is the exact string the JSON view
// already serialises (FR-VND-08). Kept local to vnd rather than shared so the
// module stays self-contained, matching pur and anl each carrying their own.
func wantsXLSX(r *http.Request) bool { return r.URL.Query().Get("export") == "xlsx" }

func writeXLSX(w http.ResponseWriter, report, rangeLabel string, headers []string, rows [][]string) {
	f := excelize.NewFile()
	defer f.Close()
	sheet := f.GetSheetName(0)
	for i, h := range headers {
		cell, _ := excelize.CoordinatesToCellName(i+1, 1)
		_ = f.SetCellValue(sheet, cell, h)
	}
	for rowIdx, row := range rows {
		for colIdx, v := range row {
			cell, _ := excelize.CoordinatesToCellName(colIdx+1, rowIdx+2)
			_ = f.SetCellValue(sheet, cell, v)
		}
	}
	w.Header().Set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
	w.Header().Set("Content-Disposition", `attachment; filename="`+report+`-`+rangeLabel+`.xlsx"`)
	w.WriteHeader(http.StatusOK)
	_ = f.Write(w)
}

// rangeLabel names the exported window for the filename: "from_to", a single
// bound, or "all" when unfiltered.
func rangeLabel(from, to string) string {
	switch {
	case from != "" && to != "":
		return from + "_" + to
	case from != "":
		return "from-" + from
	case to != "":
		return "to-" + to
	default:
		return "all"
	}
}

// slugFilename keeps a vendor name safe for a Content-Disposition filename:
// spaces and any non [A-Za-z0-9._-] byte become '-'.
func slugFilename(s string) string {
	var b strings.Builder
	for _, r := range s {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '.', r == '_', r == '-':
			b.WriteRune(r)
		default:
			b.WriteByte('-')
		}
	}
	out := strings.Trim(b.String(), "-")
	if out == "" {
		return "vendor"
	}
	return out
}

func createVendor(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Name           string  `json:"name"`
			Type           string  `json:"type"`
			Phone          string  `json:"phone"`
			Address        string  `json:"address"`
			GSTIN          *string `json:"gstin"`
			OpeningBalance string  `json:"openingBalance"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Name == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "name is required")
			return
		}
		if req.Type != "farm" {
			req.Type = "mandi"
		}
		opening := dec.Zero
		if req.OpeningBalance != "" {
			var err error
			if opening, err = dec.New(req.OpeningBalance); err != nil {
				httpapi.WriteError(w, http.StatusBadRequest, "openingBalance must be a number")
				return
			}
			opening = dec.Money(opening)
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "vendor create failed")
			return
		}
		defer tx.Rollback(r.Context())

		id := uuid.New()
		if _, err := tx.Exec(r.Context(), `
			INSERT INTO vendors (tenant_id, id, name, type, phone, address, gstin, opening_balance)
			VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7)`,
			id, req.Name, req.Type, req.Phone, req.Address, req.GSTIN, opening); err != nil {
			if isUniqueViolation(err) {
				httpapi.WriteError(w, http.StatusConflict, "a vendor with this name and phone already exists")
				return
			}
			httpapi.WriteError(w, http.StatusInternalServerError, "vendor create failed")
			return
		}

		// The opening balance is the khata's first entry (FR-VND-05's opening
		// term), so the ledger alone reproduces the balance.
		if !opening.IsZero() {
			if err := ledger.Post(r.Context(), tx, ledger.Posting{
				Account: khataAccount(id), Delta: opening,
				RefType: "opening_balance", RefID: id.String(), CreatedBy: caller.UserID,
			}); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "vendor create failed")
				return
			}
		}
		if err := tx.Commit(r.Context()); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "vendor create failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{"id": id})
	}
}

// quickCreateVendor is the buyer's mandi-side "new supplier" — a minimal vendor
// created from the buying flow under PUR write, for when a vendor is standing in
// the market but is not yet in the book and the buyer cannot reach the admin. It
// returns the whole vendor so the app can select it into the purchase at once.
func quickCreateVendor(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Name  string `json:"name"`
			Type  string `json:"type"`
			Phone string `json:"phone"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || strings.TrimSpace(req.Name) == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "name is required")
			return
		}
		req.Name = strings.TrimSpace(req.Name)
		if req.Type != "farm" {
			req.Type = "mandi"
		}

		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "vendor create failed")
			return
		}
		defer tx.Rollback(r.Context())

		v := Vendor{ID: uuid.New(), Name: req.Name, Type: req.Type, Phone: req.Phone,
			OpeningBalance: "0", Status: "active", Balance: "0", ItemCount: 0}
		if _, err := tx.Exec(r.Context(), `
			INSERT INTO vendors (tenant_id, id, name, type, phone, address, gstin, opening_balance)
			VALUES (current_tenant(), $1, $2, $3, $4, '', NULL, 0)`,
			v.ID, v.Name, v.Type, v.Phone); err != nil {
			if isUniqueViolation(err) {
				httpapi.WriteError(w, http.StatusConflict, "a vendor with this name and phone already exists")
				return
			}
			httpapi.WriteError(w, http.StatusInternalServerError, "vendor create failed")
			return
		}
		if err := tx.Commit(r.Context()); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "vendor create failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, v)
	}
}

func listVendors(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		// A malformed itemId must not silently mean "no filter". The SQL below
		// only reaches its ::uuid cast when item_vendors has a candidate row, so
		// a typo'd id can return the WHOLE vendor book with a 200 — which reads
		// as "this item has no suppliers" and is indistinguishable from the real
		// fallback. Reject it here instead.
		if v := r.URL.Query().Get("itemId"); v != "" {
			if _, err := uuid.Parse(v); err != nil {
				httpapi.WriteError(w, http.StatusBadRequest, "itemId must be a uuid")
				return
			}
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "vendor list failed")
			return
		}
		defer tx.Rollback(r.Context())

		rows, err := tx.Query(r.Context(), `
			SELECT v.id, v.name, v.type, v.phone, v.address, v.gstin,
			       trim_scale(v.opening_balance)::text, v.status,
			       trim_scale(COALESCE(a.cached_balance, 0))::text,
			       -- How many items this vendor supplies, for the badge that
			       -- opens the assignment screen. Counted here rather than by
			       -- the client, which would otherwise need one call per row.
			       (SELECT COUNT(*) FROM item_vendors iv3
			         WHERE iv3.tenant_id = v.tenant_id AND iv3.vendor_id = v.id)
			FROM vendors v
			LEFT JOIN ledger_accounts a
			  ON a.tenant_id = v.tenant_id AND a.kind = 'vendor_khata' AND a.key = v.id::text
			WHERE v.tenant_id = current_tenant() AND ($1 = '1' OR v.status = 'active')
			  -- Request #4: at purchase, offer only this item's suppliers. An
			  -- item with no associations yet falls through to the full list
			  -- rather than showing nothing, because an empty vendor dropdown
			  -- stops the mandi run dead and a long one merely slows it.
			  AND ($2 = '' OR EXISTS (
			      SELECT 1 FROM item_vendors iv
			      WHERE iv.tenant_id = v.tenant_id AND iv.vendor_id = v.id
			        AND iv.item_id = $2::uuid)
			   OR NOT EXISTS (
			      SELECT 1 FROM item_vendors iv2
			      WHERE iv2.tenant_id = current_tenant() AND $2 <> ''
			        AND iv2.item_id = NULLIF($2, '')::uuid))
			ORDER BY v.name LIMIT 500`,
			r.URL.Query().Get("includeInactive"), r.URL.Query().Get("itemId"))
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "vendor list failed")
			return
		}
		defer rows.Close()
		vendors := []Vendor{}
		for rows.Next() {
			var v Vendor
			if err := rows.Scan(&v.ID, &v.Name, &v.Type, &v.Phone, &v.Address, &v.GSTIN,
				// 10 cols / 10 scans.
				&v.OpeningBalance, &v.Status, &v.Balance, &v.ItemCount); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "vendor list failed")
				return
			}
			vendors = append(vendors, v)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"vendors": vendors})
	}
}

// deleteVendor enforces FR-VND-10: a vendor with balance or history cannot be
// deleted, only deactivated. Unused vendors delete cleanly.
func deleteVendor(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		vendorID, err := uuid.Parse(chi.URLParam(r, "vendorID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid vendor id")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "vendor delete failed")
			return
		}
		defer tx.Rollback(r.Context())

		// Say WHAT is in the way and what it is worth, not just that something
		// is. "vendor has khata history" left the operator with no idea whether
		// they owed this vendor money or simply bought from them once.
		var entries, payments, purchases int
		var balance string
		var name string
		if err := tx.QueryRow(r.Context(), `
			SELECT v.name,
			  (SELECT count(*) FROM ledger_entries WHERE tenant_id = current_tenant() AND kind = 'vendor_khata' AND key = $1),
			  (SELECT count(*) FROM vendor_payments WHERE tenant_id = current_tenant() AND vendor_id = $2),
			  (SELECT count(*) FROM purchases WHERE tenant_id = current_tenant() AND vendor_id = $2),
			  COALESCE((SELECT trim_scale(cached_balance)::text FROM ledger_accounts
			            WHERE tenant_id = current_tenant() AND kind = 'vendor_khata' AND key = $1), '0')
			FROM vendors v WHERE v.tenant_id = current_tenant() AND v.id = $2`,
			vendorID.String(), vendorID).Scan(&name, &entries, &payments, &purchases, &balance); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "vendor not found")
			return
		}
		if entries > 0 || payments > 0 {
			parts := []string{}
			if purchases > 0 {
				parts = append(parts, strconv.Itoa(purchases)+" purchase(s)")
			}
			if payments > 0 {
				parts = append(parts, strconv.Itoa(payments)+" payment(s)")
			}
			if len(parts) == 0 {
				parts = append(parts, strconv.Itoa(entries)+" khata entries")
			}
			msg := name + " cannot be deleted — the khata has " + strings.Join(parts, " and ")
			if balance != "0" {
				msg += ", and a balance of " + balance
			}
			msg += ". Deactivate instead: that removes them from every picker and keeps the khata readable."
			httpapi.WriteError(w, http.StatusConflict, msg)
			return
		}
		tag, err := tx.Exec(r.Context(), `DELETE FROM vendors WHERE tenant_id = current_tenant() AND id = $1`, vendorID)
		if err != nil || tag.RowsAffected() == 0 {
			httpapi.WriteError(w, http.StatusNotFound, "vendor not found")
			return
		}
		if err := tx.Commit(r.Context()); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "vendor delete failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}

// updateVendor is the FR-VND-10 edit/deactivate path the delete guard points
// at: a partial update where a nil field is left untouched (COALESCE), so
// PATCH {"status":"inactive"} deactivates without deleting and PATCH
// {"status":"active"} reactivates. Only {active,inactive} are valid statuses.
func updateVendor(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		vendorID, err := uuid.Parse(chi.URLParam(r, "vendorID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid vendor id")
			return
		}
		var req struct {
			Name    *string `json:"name"`
			Type    *string `json:"type"`
			Phone   *string `json:"phone"`
			Address *string `json:"address"`
			GSTIN   *string `json:"gstin"`
			Status  *string `json:"status"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid vendor update")
			return
		}
		if req.Status != nil && *req.Status != "active" && *req.Status != "inactive" {
			httpapi.WriteError(w, http.StatusBadRequest, "status must be active or inactive")
			return
		}
		if req.Type != nil && *req.Type != "farm" && *req.Type != "mandi" {
			httpapi.WriteError(w, http.StatusBadRequest, "type must be farm or mandi")
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "vendor update failed")
			return
		}
		defer tx.Rollback(r.Context())

		// COALESCE keeps every column that was omitted from the JSON body; only
		// the fields the caller sent are overwritten.
		tag, err := tx.Exec(r.Context(), `
			UPDATE vendors SET
				name    = COALESCE($2, name),
				type    = COALESCE($3, type),
				phone   = COALESCE($4, phone),
				address = COALESCE($5, address),
				gstin   = COALESCE($6, gstin),
				status  = COALESCE($7, status),
				updated_at = now()
			WHERE tenant_id = current_tenant() AND id = $1`,
			vendorID, req.Name, req.Type, req.Phone, req.Address, req.GSTIN, req.Status)
		if err != nil {
			if isUniqueViolation(err) {
				httpapi.WriteError(w, http.StatusConflict, "a vendor with this name and phone already exists")
				return
			}
			httpapi.WriteError(w, http.StatusInternalServerError, "vendor update failed")
			return
		}
		if tag.RowsAffected() == 0 {
			httpapi.WriteError(w, http.StatusNotFound, "vendor not found")
			return
		}
		if err := audit.Record(r.Context(), tx, caller.UserID, "vendor.updated",
			"vendor", vendorID.String(), nil, map[string]any{"status": req.Status}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "vendor update failed")
			return
		}
		if err := tx.Commit(r.Context()); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "vendor update failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}

// khataBook returns the dated ledger with a running balance per row
// (FR-VND-08), straight from ledger entries.
func khataBook(d modules.Deps) http.HandlerFunc {
	type entry struct {
		Ts             time.Time       `json:"ts"`
		Type           string          `json:"type"`
		Delta          string          `json:"delta"`
		RunningBalance string          `json:"runningBalance"`
		Meta           json.RawMessage `json:"meta"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		vendorID, err := uuid.Parse(chi.URLParam(r, "vendorID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid vendor id")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "khata load failed")
			return
		}
		defer tx.Rollback(r.Context())

		from, to := r.URL.Query().Get("from"), r.URL.Query().Get("to")
		// The running balance is computed over the vendor's WHOLE ledger and only
		// then filtered, so a date-filtered page still carries the opening balance
		// forward. Windowing after the WHERE would restart the total at the first
		// in-window entry and disagree with the current-balance card.
		rows, err := tx.Query(r.Context(), `
			WITH ledger AS (
				SELECT ts, id, ref_type, delta, meta,
				       SUM(delta) OVER (ORDER BY ts, id) AS running
				FROM ledger_entries
				WHERE tenant_id = current_tenant() AND kind = 'vendor_khata' AND key = $1
			)
			SELECT ts, ref_type, trim_scale(delta)::text, trim_scale(running)::text, meta
			FROM ledger
			WHERE ($2 = '' OR ts >= $2::timestamptz)
			  AND ($3 = '' OR ts < $3::timestamptz + interval '1 day')
			ORDER BY ts, id`,
			vendorID.String(), from, to)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "khata load failed")
			return
		}
		defer rows.Close()
		book := []entry{}
		for rows.Next() {
			var e entry
			if err := rows.Scan(&e.Ts, &e.Type, &e.Delta, &e.RunningBalance, &e.Meta); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "khata load failed")
				return
			}
			book = append(book, e)
		}

		// FR-VND-08 spreadsheet export: the exact rows the JSON path produced,
		// same from/to window, mirroring anl's ?export=xlsx convention. Money is
		// the identical trim_scale string the on-screen ledger shows.
		if wantsXLSX(r) {
			var name string
			if err := tx.QueryRow(r.Context(),
				`SELECT name FROM vendors WHERE tenant_id = current_tenant() AND id = $1`,
				vendorID).Scan(&name); err != nil {
				name = vendorID.String()
			}
			rows := make([][]string, len(book))
			for i, e := range book {
				rows[i] = []string{e.Ts.Format(time.RFC3339), e.Type, e.Delta, e.RunningBalance}
			}
			writeXLSX(w, "khata-"+slugFilename(name), rangeLabel(from, to),
				[]string{"Date", "Type", "Delta", "Running Balance"}, rows)
			return
		}

		bal, err := ledger.Balance(r.Context(), tx, khataAccount(vendorID))
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "khata load failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"entries": book, "balance": bal.String()})
	}
}

func recordPayment(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		vendorID, err := uuid.Parse(chi.URLParam(r, "vendorID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid vendor id")
			return
		}
		var req struct {
			Amount    string `json:"amount"`
			Mode      string `json:"mode"`
			Reference string `json:"reference"`
			Note      string `json:"note"`
			Date      string `json:"date"` // optional yyyy-mm-dd; defaults to now
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid payment")
			return
		}
		amount, err := dec.New(req.Amount)
		if err != nil || !amount.IsPositive() {
			httpapi.WriteError(w, http.StatusBadRequest, "amount must be a positive number")
			return
		}
		amount = dec.Money(amount)
		switch req.Mode {
		case "cash", "upi", "bank":
		default:
			httpapi.WriteError(w, http.StatusBadRequest, "mode must be cash, upi, or bank")
			return
		}
		ts := time.Now()
		if req.Date != "" {
			if ts, err = time.Parse("2006-01-02", req.Date); err != nil {
				httpapi.WriteError(w, http.StatusBadRequest, "date must be yyyy-mm-dd")
				return
			}
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "payment failed")
			return
		}
		defer tx.Rollback(r.Context())

		if !vendorExists(r, tx, vendorID) {
			httpapi.WriteError(w, http.StatusNotFound, "vendor not found")
			return
		}
		paymentID := uuid.New()
		if _, err := tx.Exec(r.Context(), `
			INSERT INTO vendor_payments (tenant_id, id, vendor_id, amount, mode, reference, note, recorded_by, ts)
			VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8)`,
			paymentID, vendorID, amount, req.Mode, req.Reference, req.Note, caller.UserID, ts); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "payment failed")
			return
		}
		if err := ledger.Post(r.Context(), tx, ledger.Posting{
			Account: khataAccount(vendorID), Delta: amount.Neg(),
			RefType: "vendor_payment", RefID: paymentID.String(),
			Meta:      map[string]any{"mode": req.Mode, "reference": req.Reference, "note": req.Note},
			CreatedBy: caller.UserID,
		}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "payment failed")
			return
		}
		if err := audit.Record(r.Context(), tx, caller.UserID, "khata.payment_recorded",
			"vendor", vendorID.String(), nil,
			map[string]any{"amount": amount.String(), "mode": req.Mode, "reference": req.Reference}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "payment failed")
			return
		}
		if err := tx.Commit(r.Context()); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "payment failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{"id": paymentID})
	}
}

func recordAdjustment(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		vendorID, err := uuid.Parse(chi.URLParam(r, "vendorID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid vendor id")
			return
		}
		var req struct {
			Direction string `json:"direction"`
			Amount    string `json:"amount"`
			Reason    string `json:"reason"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid adjustment")
			return
		}
		// The mandatory reason is the FR-VND-07 rule.
		if strings.TrimSpace(req.Reason) == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "reason is required")
			return
		}
		if req.Direction != "credit" && req.Direction != "debit" {
			httpapi.WriteError(w, http.StatusBadRequest, "direction must be credit or debit")
			return
		}
		amount, err := dec.New(req.Amount)
		if err != nil || !amount.IsPositive() {
			httpapi.WriteError(w, http.StatusBadRequest, "amount must be a positive number")
			return
		}
		amount = dec.Money(amount)
		delta := amount
		if req.Direction == "debit" {
			delta = amount.Neg()
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "adjustment failed")
			return
		}
		defer tx.Rollback(r.Context())

		if !vendorExists(r, tx, vendorID) {
			httpapi.WriteError(w, http.StatusNotFound, "vendor not found")
			return
		}
		adjID := uuid.New()
		if _, err := tx.Exec(r.Context(), `
			INSERT INTO khata_adjustments (tenant_id, id, vendor_id, direction, amount, reason, recorded_by)
			VALUES (current_tenant(), $1, $2, $3, $4, $5, $6)`,
			adjID, vendorID, req.Direction, amount, req.Reason, caller.UserID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "adjustment failed")
			return
		}
		if err := ledger.Post(r.Context(), tx, ledger.Posting{
			Account: khataAccount(vendorID), Delta: delta,
			RefType: "khata_adjustment", RefID: adjID.String(),
			Meta:      map[string]any{"direction": req.Direction, "reason": req.Reason},
			CreatedBy: caller.UserID,
		}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "adjustment failed")
			return
		}
		if err := audit.Record(r.Context(), tx, caller.UserID, "khata.adjustment_recorded",
			"vendor", vendorID.String(), nil,
			map[string]any{"direction": req.Direction, "amount": amount.String(), "reason": req.Reason}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "adjustment failed")
			return
		}
		if err := tx.Commit(r.Context()); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "adjustment failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{"id": adjID})
	}
}

// outstanding lists vendors with nonzero balances, sortable by amount
// (FR-VND-09). Oldest-unpaid sorting arrives with purchase data in B3.
// outstanding lists every vendor carrying a nonzero khata balance, sortable by
// amount (default) or by oldest unpaid date (FR-VND-09). "Oldest unpaid" is
// FIFO over the append-only ledger: payments settle credits oldest-first, so
// the age of the balance is the timestamp of the earliest credit whose running
// total still exceeds everything paid. A vendor in advance (negative balance)
// has nothing unpaid, so its date is null and it sorts last.
func outstanding(d modules.Deps) http.HandlerFunc {
	type row struct {
		VendorID     uuid.UUID  `json:"vendorId"`
		Name         string     `json:"name"`
		Phone        string     `json:"phone"`
		Balance      string     `json:"balance"`
		OldestUnpaid *time.Time `json:"oldestUnpaid"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		// sort=oldest ranks by age of the unsettled balance; anything else keeps
		// the largest-balance-first default.
		order := `ORDER BY k.cached_balance DESC`
		if r.URL.Query().Get("sort") == "oldest" {
			order = `ORDER BY o.oldest_unpaid ASC NULLS LAST, k.cached_balance DESC`
		}

		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "outstanding load failed")
			return
		}
		defer tx.Rollback(r.Context())

		rows, err := tx.Query(r.Context(), `
			WITH khata AS (
				SELECT a.key AS vkey, a.cached_balance
				FROM ledger_accounts a
				WHERE a.tenant_id = current_tenant() AND a.kind = 'vendor_khata'
				  AND a.cached_balance <> 0
			),
			paid AS (
				SELECT e.key AS vkey, COALESCE(SUM(-e.delta), 0) AS paid_total
				FROM ledger_entries e
				WHERE e.tenant_id = current_tenant() AND e.kind = 'vendor_khata' AND e.delta < 0
				GROUP BY e.key
			),
			credits AS (
				SELECT e.key AS vkey, e.ts,
				       SUM(e.delta) OVER (PARTITION BY e.key ORDER BY e.ts, e.id
				                          ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS cum
				FROM ledger_entries e
				WHERE e.tenant_id = current_tenant() AND e.kind = 'vendor_khata' AND e.delta > 0
			),
			oldest AS (
				SELECT c.vkey, MIN(c.ts) AS oldest_unpaid
				FROM credits c
				LEFT JOIN paid p ON p.vkey = c.vkey
				WHERE c.cum > COALESCE(p.paid_total, 0)
				GROUP BY c.vkey
			)
			SELECT v.id, v.name, v.phone, trim_scale(k.cached_balance)::text, o.oldest_unpaid
			FROM khata k
			JOIN vendors v ON v.tenant_id = current_tenant() AND v.id::text = k.vkey
			LEFT JOIN oldest o ON o.vkey = k.vkey
			`+order)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "outstanding load failed")
			return
		}
		defer rows.Close()
		out := []row{}
		for rows.Next() {
			var o row
			// 5 targets for the 5 selected columns.
			if err := rows.Scan(&o.VendorID, &o.Name, &o.Phone, &o.Balance, &o.OldestUnpaid); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "outstanding load failed")
				return
			}
			out = append(out, o)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"outstanding": out})
	}
}

func vendorExists(r *http.Request, tx pgx.Tx, vendorID uuid.UUID) bool {
	var ok bool
	err := tx.QueryRow(r.Context(),
		`SELECT EXISTS (SELECT 1 FROM vendors WHERE tenant_id = current_tenant() AND id = $1 AND status = 'active')`, vendorID).Scan(&ok)
	return err == nil && ok
}

func isUniqueViolation(err error) bool {
	var pgErr interface{ SQLState() string }
	return errors.As(err, &pgErr) && pgErr.SQLState() == "23505"
}
