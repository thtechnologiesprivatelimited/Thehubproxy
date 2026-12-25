// Package inv implements M14: the marketplace invoice generated against the
// uploaded PO (FR-INV-01), with net billable quantities defaulting from
// dispatch minus typed returns, grade pricing from the carried grade,
// per-line overrides before issue, and strictly gap-free numbering with a
// financial-year prefix allocated only in the issue transaction (FR-INV-02).
// Issued invoices are immutable; changes become linked corrective records
// (FR-INV-05). Tax fields and PDF rendering lock after Q-06 (FR-INV-03/04).
package inv

import (
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/numseries"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

func Register(reg *httpapi.Registrar, d modules.Deps) {
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/invoices/from-po/{poID}", Module: rbac.INV, Need: rbac.Write, Handler: fromPO(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPatch, Pattern: "/invoices/{invoiceID}/lines/{lineID}", Module: rbac.INV, Need: rbac.Write, Handler: overrideLine(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/invoices/{invoiceID}/issue", Module: rbac.INV, Need: rbac.Write, Handler: issue(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/invoices/{invoiceID}/correct", Module: rbac.INV, Need: rbac.Write, Handler: correctInvoice(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/invoices", Module: rbac.INV, Need: rbac.Read, Handler: list(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/invoices/{invoiceID}", Module: rbac.INV, Need: rbac.Read, Handler: get(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/invoices/{invoiceID}/pdf", Module: rbac.INV, Need: rbac.Read, Handler: getPDF(d)})
}

// fyPrefix computes the Indian financial-year prefix (Apr–Mar) for a date.
func fyPrefix(date time.Time) string {
	y := date.Year()
	if date.Month() < time.April {
		y--
	}
	return fmt.Sprintf("FY%02d-%02d/INV-", y%100, (y+1)%100)
}

// fromPO builds the draft: one line per dispatch line of the PO's store and
// date, billable = dispatched − not-sent − rejected-at-gate − damaged, rate =
// PO rate adjusted by the carried grade (FR-INV-01, FR-GRD-02/09).
func fromPO(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		poID, err := uuid.Parse(chi.URLParam(r, "poID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid po id")
			return
		}
		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "invoice failed")
			return
		}
		defer tx.Rollback(ctx)

		var storeID, channelID uuid.UUID
		var date, channelCode string
		if err := tx.QueryRow(ctx, `
			SELECT p.store_id, i.channel_id, i.fulfilment_date::text, c.code
			FROM pos p
			JOIN indents i ON i.tenant_id = p.tenant_id AND i.id = p.indent_id
			JOIN channels c ON c.tenant_id = p.tenant_id AND c.id = i.channel_id
			WHERE p.tenant_id = current_tenant() AND p.id = $1 AND p.status = 'active'`,
			poID).Scan(&storeID, &channelID, &date, &channelCode); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "po not found")
			return
		}

		// What each item is billed in, from the PO the marketplace sent us. A
		// rate is quoted per ORDER PACK, so it can only be multiplied by a pack
		// count — never by the base-unit quantity the warehouse dispatched.
		basis, err := billingBasis(ctx, tx, poID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "invoice failed")
			return
		}

		// Per dispatch line for the store and date: dispatched and the typed
		// return sums. Quantities here are in the item's BASE unit.
		rows, err := tx.Query(ctx, `
			SELECT dl.item_id, dl.grade, trim_scale(dl.qty)::text,
			       trim_scale(COALESCE(SUM(rl.qty) FILTER (WHERE rl.type = 'not_sent'), 0))::text,
			       trim_scale(COALESCE(SUM(rl.qty) FILTER (WHERE rl.type = 'gate_rejected'), 0))::text,
			       trim_scale(COALESCE(SUM(rl.qty) FILTER (WHERE rl.type = 'damaged'), 0))::text
			FROM dispatch_lines dl
			JOIN dispatches dsp ON dsp.tenant_id = dl.tenant_id AND dsp.id = dl.dispatch_id AND dsp.status = 'confirmed'
			LEFT JOIN rtv_lines rl ON rl.tenant_id = dl.tenant_id AND rl.dispatch_line_id = dl.id
			WHERE dl.tenant_id = current_tenant() AND dl.store_id = $1 AND dsp.fulfilment_date = $2::date
			GROUP BY dl.id, dl.item_id, dl.grade, dl.qty`, storeID, date)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "invoice failed")
			return
		}
		type draftLine struct {
			item                           uuid.UUID
			grade                          string
			dispatched, notSent, gate, dmg dec.D
		}
		var lines []draftLine
		for rows.Next() {
			var l draftLine
			var q, ns, gr, dm string
			if err := rows.Scan(&l.item, &l.grade, &q, &ns, &gr, &dm); err != nil {
				rows.Close()
				httpapi.WriteError(w, http.StatusInternalServerError, "invoice failed")
				return
			}
			l.dispatched, l.notSent, l.gate, l.dmg =
				dec.MustNew(q), dec.MustNew(ns), dec.MustNew(gr), dec.MustNew(dm)
			lines = append(lines, l)
		}
		rows.Close()
		if len(lines) == 0 {
			httpapi.WriteError(w, http.StatusConflict, "no confirmed dispatches for this PO's store and date")
			return
		}

		// Refuse before writing anything. A draft that silently prices an item
		// at zero, or picks one of two conflicting rates, is worse than no
		// draft: it looks like a real invoice and someone sends it.
		for _, l := range lines {
			if _, err := basis.for_(l.item); err != nil {
				httpapi.WriteError(w, http.StatusConflict, err.Error())
				return
			}
		}

		fdate, _ := time.Parse("2006-01-02", date)
		invoiceID := uuid.New()
		if _, err := tx.Exec(ctx, `
			INSERT INTO invoices (tenant_id, id, channel_id, store_id, po_id, fulfilment_date, series_key, created_by)
			VALUES (current_tenant(), $1, $2, $3, $4, $5::date, $6, $7)`,
			invoiceID, channelID, storeID, poID, date, "invoice/"+channelCode, caller.UserID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "invoice failed")
			return
		}

		total := dec.Zero
		for _, l := range lines {
			b, _ := basis.for_(l.item) // already validated above

			// Into the unit the rate is quoted in. Every quantity on the line
			// converts by the same factor, so the arithmetic the buyer checks —
			// dispatched − notSent − gate − damaged = billable — still holds.
			disp, ns := b.toBilled(l.dispatched), b.toBilled(l.notSent)
			gate, dmg := b.toBilled(l.gate), b.toBilled(l.dmg)
			billable := disp.Sub(ns).Sub(gate).Sub(dmg)
			if billable.IsNegative() {
				billable = dec.Zero
			}
			rate := b.rate
			if l.grade == "B" {
				rate = dec.Money(rate.Div(dec.FromInt(2))) // A-01 grade pricing
			}
			amount := dec.Money(billable.Mul(rate))
			total = total.Add(amount)
			if _, err := tx.Exec(ctx, `
				INSERT INTO invoice_lines (tenant_id, id, invoice_id, item_id, grade,
					dispatched_qty, not_sent_qty, gate_rejected_qty, damaged_qty, billable_qty,
					rate, amount, uom, pack_qty)
				VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
				uuid.New(), invoiceID, l.item, l.grade,
				disp, ns, gate, dmg, billable, rate, amount, b.uom, b.packQty); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "invoice failed")
				return
			}
		}
		totals, _ := json.Marshal(map[string]string{"grandTotal": total.String()})
		if _, err := tx.Exec(ctx, `
			UPDATE invoices SET totals = $2 WHERE tenant_id = current_tenant() AND id = $1`,
			invoiceID, totals); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "invoice failed")
			return
		}
		_ = fdate
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "invoice failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{"id": invoiceID, "grandTotal": total.String()})
	}
}

// overrideLine adjusts a draft line's billable quantity before issue
// (FR-INV-01); issued invoices are untouchable.
func overrideLine(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		invoiceID, err1 := uuid.Parse(chi.URLParam(r, "invoiceID"))
		lineID, err2 := uuid.Parse(chi.URLParam(r, "lineID"))
		if err1 != nil || err2 != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid ids")
			return
		}
		var req struct {
			BillableQty string `json:"billableQty"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "billableQty is required")
			return
		}
		qty, err := dec.New(req.BillableQty)
		if err != nil || qty.IsNegative() {
			httpapi.WriteError(w, http.StatusBadRequest, "billableQty must be non-negative")
			return
		}
		qty = dec.Qty(qty)

		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "override failed")
			return
		}
		defer tx.Rollback(ctx)

		var status string
		if err := tx.QueryRow(ctx, `
			SELECT status FROM invoices WHERE tenant_id = current_tenant() AND id = $1 FOR UPDATE`,
			invoiceID).Scan(&status); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "invoice not found")
			return
		}
		if status != "draft" {
			httpapi.WriteError(w, http.StatusConflict, "issued invoices are immutable; create a corrective record instead")
			return
		}
		var rate dec.D
		if err := tx.QueryRow(ctx, `
			UPDATE invoice_lines SET billable_qty = $3, overridden = TRUE,
			       amount = round($3 * rate, 2)
			WHERE tenant_id = current_tenant() AND id = $1 AND invoice_id = $2
			RETURNING rate`, lineID, invoiceID, qty).Scan(&rate); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "invoice line not found")
			return
		}
		if _, err := tx.Exec(ctx, `
			UPDATE invoices SET totals = jsonb_build_object('grandTotal',
				trim_scale((SELECT SUM(amount) FROM invoice_lines
				 WHERE tenant_id = current_tenant() AND invoice_id = $1))::text)
			WHERE tenant_id = current_tenant() AND id = $1`, invoiceID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "override failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "override failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}

// issue allocates the gap-free number INSIDE the issuing transaction
// (FR-INV-02): a rolled-back issue returns the number; discarded drafts never
// consume one.
func issue(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		invoiceID, err := uuid.Parse(chi.URLParam(r, "invoiceID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid invoice id")
			return
		}
		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "issue failed")
			return
		}
		defer tx.Rollback(ctx)

		var status, seriesKey, date string
		if err := tx.QueryRow(ctx, `
			SELECT status, series_key, fulfilment_date::text FROM invoices
			WHERE tenant_id = current_tenant() AND id = $1 FOR UPDATE`,
			invoiceID).Scan(&status, &seriesKey, &date); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "invoice not found")
			return
		}
		if status != "draft" {
			httpapi.WriteError(w, http.StatusConflict, "invoice is already issued")
			return
		}
		fdate, _ := time.Parse("2006-01-02", date)
		n, formatted, err := numseries.Allocate(ctx, tx, seriesKey, fyPrefix(fdate))
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "issue failed")
			return
		}
		if _, err := tx.Exec(ctx, `
			UPDATE invoices SET status = 'issued', number = $2, formatted_number = $3, issued_at = now()
			WHERE tenant_id = current_tenant() AND id = $1`, invoiceID, n, formatted); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "issue failed")
			return
		}
		if err := audit.Record(ctx, tx, caller.UserID, "invoice.issued", "invoice", invoiceID.String(),
			nil, map[string]any{"number": formatted}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "issue failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "issue failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"number": formatted})
	}
}

// correctInvoice creates the linked corrective record for an issued invoice
// (FR-INV-05, TC-INV-04): a new draft copies the issued lines with
// corrected_of_id set, and the original is marked corrected — its number,
// lines, total and PDF stay immutable. The corrective draft is then amendable
// (overrideLine) and issued with its own sequential number.
func correctInvoice(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		invoiceID, err := uuid.Parse(chi.URLParam(r, "invoiceID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid invoice id")
			return
		}
		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "correction failed")
			return
		}
		defer tx.Rollback(ctx)

		var status, date, seriesKey string
		var channelID, storeID, poID uuid.UUID
		if err := tx.QueryRow(ctx, `
			SELECT status, channel_id, store_id, po_id, fulfilment_date::text, series_key
			FROM invoices WHERE tenant_id = current_tenant() AND id = $1 FOR UPDATE`,
			invoiceID).Scan(&status, &channelID, &storeID, &poID, &date, &seriesKey); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "invoice not found")
			return
		}
		if status != "issued" {
			httpapi.WriteError(w, http.StatusConflict, "only an issued invoice can be corrected")
			return
		}

		newID := uuid.New()
		if _, err := tx.Exec(ctx, `
			INSERT INTO invoices (tenant_id, id, channel_id, store_id, po_id, fulfilment_date, series_key, corrected_of_id, created_by)
			VALUES (current_tenant(), $1, $2, $3, $4, $5::date, $6, $7, $8)`,
			newID, channelID, storeID, poID, date, seriesKey, invoiceID, caller.UserID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "correction failed")
			return
		}
		if _, err := tx.Exec(ctx, `
			-- uom and pack_qty travel with the quantities. They are not
			-- decoration: the copied figures are in the BILLED unit, and a
			-- corrective line that loses its unit gets relabelled with the
			-- item's base unit by the PDF's fallback — printing "12 piece"
			-- for 6 packs of 2. The amount would stay right while the
			-- document the marketplace reconciles against went wrong.
			-- 14 cols / 14 selected.
			INSERT INTO invoice_lines (tenant_id, id, invoice_id, item_id, grade,
				dispatched_qty, not_sent_qty, gate_rejected_qty, damaged_qty, billable_qty, overridden, rate, amount,
				uom, pack_qty)
			SELECT current_tenant(), gen_random_uuid(), $1, item_id, grade,
				dispatched_qty, not_sent_qty, gate_rejected_qty, damaged_qty, billable_qty, overridden, rate, amount,
				uom, pack_qty
			FROM invoice_lines WHERE tenant_id = current_tenant() AND invoice_id = $2`,
			newID, invoiceID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "correction failed")
			return
		}
		if _, err := tx.Exec(ctx, `
			UPDATE invoices SET status = 'corrected' WHERE tenant_id = current_tenant() AND id = $1`,
			invoiceID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "correction failed")
			return
		}
		if err := audit.Record(ctx, tx, caller.UserID, "invoice.corrected", "invoice", invoiceID.String(),
			map[string]any{"status": "issued"}, map[string]any{"status": "corrected", "correctiveId": newID.String()}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "correction failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "correction failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{"id": newID, "correctedOfId": invoiceID})
	}
}

type invLine struct {
	ID           uuid.UUID `json:"id"`
	NameEn       string    `json:"nameEn"`
	Grade        string    `json:"grade"`
	Dispatched   string    `json:"dispatchedQty"`
	NotSent      string    `json:"notSentQty"`
	GateRejected string    `json:"gateRejectedQty"`
	Damaged      string    `json:"damagedQty"`
	Billable     string    `json:"billableQty"`
	Overridden   bool      `json:"overridden"`
	Rate         string    `json:"rate"`
	Amount       string    `json:"amount"`
	// The unit every quantity AND the rate on this line are in. Without it the
	// screen showed bare numbers that are PACKS while the PDF for the same
	// invoice said "14 pack" — two documents disagreeing about one line.
	UOM string `json:"uom"`
}

func get(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		invoiceID, err := uuid.Parse(chi.URLParam(r, "invoiceID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid invoice id")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "load failed")
			return
		}
		defer tx.Rollback(r.Context())

		var status, date string
		var formatted *string
		var totals json.RawMessage
		var storeCode, channel string
		if err := tx.QueryRow(r.Context(), `
			SELECT i.status, i.fulfilment_date::text, i.formatted_number, i.totals, s.store_code, c.code
			FROM invoices i
			JOIN stores s ON s.tenant_id = i.tenant_id AND s.id = i.store_id
			JOIN channels c ON c.tenant_id = i.tenant_id AND c.id = i.channel_id
			WHERE i.tenant_id = current_tenant() AND i.id = $1`,
			invoiceID).Scan(&status, &date, &formatted, &totals, &storeCode, &channel); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "invoice not found")
			return
		}
		rows, err := tx.Query(r.Context(), `
			SELECT l.id, it.name_en, l.grade, trim_scale(l.dispatched_qty)::text,
			       trim_scale(l.not_sent_qty)::text, trim_scale(l.gate_rejected_qty)::text,
			       trim_scale(l.damaged_qty)::text, trim_scale(l.billable_qty)::text,
			       l.overridden, trim_scale(l.rate)::text, trim_scale(l.amount)::text,
			       COALESCE(NULLIF(l.uom, ''), it.base_uom)
			FROM invoice_lines l
			JOIN items it ON it.tenant_id = l.tenant_id AND it.id = l.item_id
			WHERE l.tenant_id = current_tenant() AND l.invoice_id = $1
			ORDER BY it.name_en`, invoiceID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "load failed")
			return
		}
		defer rows.Close()
		lines := []invLine{}
		for rows.Next() {
			var l invLine
			if err := rows.Scan(&l.ID, &l.NameEn, &l.Grade, &l.Dispatched, &l.NotSent,
				&l.GateRejected, &l.Damaged, &l.Billable, &l.Overridden, &l.Rate, &l.Amount,
				&l.UOM); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "load failed")
				return
			}
			lines = append(lines, l)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"id": invoiceID, "status": status, "date": date, "number": formatted,
			"storeCode": storeCode, "channel": channel, "totals": totals, "lines": lines,
		})
	}
}

func list(d modules.Deps) http.HandlerFunc {
	type row struct {
		ID          uuid.UUID       `json:"id"`
		Number      *string         `json:"number"`
		Status      string          `json:"status"`
		Channel     string          `json:"channel"`
		StoreCode   string          `json:"storeCode"`
		Date        string          `json:"date"`
		Totals      json.RawMessage `json:"totals"`
		CorrectedOf *string         `json:"correctedOfId"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "list failed")
			return
		}
		defer tx.Rollback(r.Context())
		// Filter by channel, store code and a date range (FR-INV-06); a legacy
		// single ?date= maps to from=to=date.
		channel := r.URL.Query().Get("channel")
		store := r.URL.Query().Get("store")
		from, to := r.URL.Query().Get("from"), r.URL.Query().Get("to")
		if date := r.URL.Query().Get("date"); date != "" {
			from, to = date, date
		}
		rows, err := tx.Query(r.Context(), `
			SELECT i.id, i.formatted_number, i.status, c.code, s.store_code, i.fulfilment_date::text, i.totals, i.corrected_of_id::text
			FROM invoices i
			JOIN stores s ON s.tenant_id = i.tenant_id AND s.id = i.store_id
			JOIN channels c ON c.tenant_id = i.tenant_id AND c.id = i.channel_id
			WHERE i.tenant_id = current_tenant()
			  AND ($1 = '' OR c.code = $1)
			  AND ($2 = '' OR s.store_code = $2)
			  AND ($3 = '' OR i.fulfilment_date >= $3::date)
			  AND ($4 = '' OR i.fulfilment_date <= $4::date)
			ORDER BY i.created_at DESC LIMIT 200`, channel, store, from, to)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "list failed")
			return
		}
		defer rows.Close()
		out := []row{}
		for rows.Next() {
			var iv row
			if err := rows.Scan(&iv.ID, &iv.Number, &iv.Status, &iv.Channel, &iv.StoreCode, &iv.Date, &iv.Totals, &iv.CorrectedOf); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "list failed")
				return
			}
			out = append(out, iv)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"invoices": out})
	}
}
