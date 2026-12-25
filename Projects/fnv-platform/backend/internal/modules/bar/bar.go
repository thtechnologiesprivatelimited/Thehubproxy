// Package bar implements the M10 backend: label payload generation per
// channel and store (FR-BAR-01), the EAN-13 / Code-128 symbology rule
// (FR-BAR-02), the channel-code match guard (FR-BAR-09), and print jobs with
// reprint audit (FR-BAR-07). Rendering to TSPL/ZPL/ESC-POS and the physical
// transport live in the mobile printer package once the RN printer spike
// lands (ADR 0002).
package bar

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/modules/pck"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

func Register(reg *httpapi.Registrar, d modules.Deps) {
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/work-order-lines/{lineID}/label", Module: rbac.BAR, Need: rbac.Read, Handler: labelPayload(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/work-order-lines/{lineID}/print-jobs", Module: rbac.BAR, Need: rbac.Read, Handler: listPrintJobs(d)})
	reg.Handle(httpapi.Route{
		Method: http.MethodPost, Pattern: "/work-order-lines/{lineID}/print-jobs", Module: rbac.BAR, Need: rbac.Write,
		Owner:   pck.LineOwner(d),
		Handler: createPrintJob(d),
	})
	reg.Handle(httpapi.Route{
		Method: http.MethodPatch, Pattern: "/print-jobs/{jobID}", Module: rbac.BAR, Need: rbac.Write,
		Owner:   jobOwner(d),
		Handler: updatePrintJob(d),
	})
}

// Symbology decides the barcode encoding (FR-BAR-02): EAN-13 for a valid
// 13-digit code with a correct check digit, Code-128 everywhere else.
func Symbology(code string) string {
	if ValidEAN13(code) {
		return "EAN13"
	}
	return "Code128"
}

// ValidEAN13 verifies length, digits, and the modulo-10 check digit.
func ValidEAN13(code string) bool {
	if len(code) != 13 {
		return false
	}
	sum := 0
	for i := 0; i < 12; i++ {
		d := int(code[i] - '0')
		if d < 0 || d > 9 {
			return false
		}
		if i%2 == 1 {
			d *= 3
		}
		sum += d
	}
	last := int(code[12] - '0')
	if last < 0 || last > 9 {
		return false
	}
	return (10-sum%10)%10 == last
}

// PackSize is what ONE pack holds — the line's target divided by how many packs
// it makes. The label previously carried the whole line target, so a line of
// 40 kg in 12 packs printed "40" on every one of the twelve 3.33 kg packs.
// Falls back to the target when the pack count is absent or unusable (a
// single-pack line divides by 1 and is unchanged).
func PackSize(targetQty string, packCount *int) string {
	if packCount == nil || *packCount <= 0 {
		return targetQty
	}
	t, err := strconv.ParseFloat(targetQty, 64)
	if err != nil {
		return targetQty
	}
	return strconv.FormatFloat(t/float64(*packCount), 'f', -1, 64)
}

type Label struct {
	ItemName     string `json:"itemName"`
	ChannelCode  string `json:"channelCode"`
	Symbology    string `json:"symbology"`
	PackSize     string `json:"packSize"`
	PackDate     string `json:"packDate"`
	StoreCode    string `json:"storeCode"`
	Price        string `json:"price,omitempty"`
	Grade        string `json:"grade"`
	Channel      string `json:"channel"`
	Footer       string `json:"footer,omitempty"`
	DefaultCount int    `json:"defaultCount"`
}

// labelPayload assembles the label for a work-order line from the item's
// channel link, enforcing FR-BAR-09: the line's channel must have a link for
// the item — a mismatched channel/item combination cannot print.
func labelPayload(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		lineID, err := uuid.Parse(chi.URLParam(r, "lineID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid line id")
			return
		}
		caller, _ := httpapi.IdentityFromContext(r.Context())
		ownFilter := uuid.Nil
		if httpapi.OwnOnly(r.Context()) {
			ownFilter = caller.UserID
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "label failed")
			return
		}
		defer tx.Rollback(r.Context())

		var itemName, grade string
		var channelID, itemID *uuid.UUID
		var storeCode *string
		var packCount *int
		var target, packDate string
		if err := tx.QueryRow(r.Context(), `
			SELECT i.name_en, l.grade, l.channel_id, l.item_id, s.store_code, l.pack_count,
			       trim_scale(l.target_qty)::text, wo.fulfilment_date::text
			FROM work_order_lines l
			JOIN items i ON i.tenant_id = l.tenant_id AND i.id = l.item_id
			LEFT JOIN stores s ON s.tenant_id = l.tenant_id AND s.id = l.store_id
			JOIN work_orders wo ON wo.tenant_id = l.tenant_id AND wo.id = l.work_order_id
			WHERE l.tenant_id = current_tenant() AND l.id = $1
			  AND ($2 = '00000000-0000-0000-0000-000000000000'::uuid OR wo.assigned_user_id = $2)`,
			// 8 columns selected, 8 Scan targets — keep in lockstep.
			lineID, ownFilter).Scan(&itemName, &grade, &channelID, &itemID, &storeCode, &packCount,
			&target, &packDate); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "work order line not found")
			return
		}
		if channelID == nil {
			httpapi.WriteError(w, http.StatusConflict, "the line has no channel; labels are per channel and store")
			return
		}

		var channelCode, channelName string
		var price *string
		var footer string
		err = tx.QueryRow(r.Context(), `
			SELECT l.channel_code, c.code, trim_scale(l.channel_price)::text,
			       COALESCE(t.branding ->> 'label_footer', '')
			FROM item_channel_links l
			JOIN channels c ON c.tenant_id = l.tenant_id AND c.id = l.channel_id
			JOIN tenants t ON t.id = l.tenant_id
			WHERE l.tenant_id = current_tenant() AND l.item_id = $1 AND l.channel_id = $2 AND l.status = 'active'`,
			*itemID, *channelID).Scan(&channelCode, &channelName, &price, &footer)
		if err != nil {
			// FR-BAR-09: no link between this item and the line's channel.
			httpapi.WriteError(w, http.StatusConflict, "this item has no code on the line's channel; label blocked")
			return
		}

		label := Label{
			ItemName:    itemName,
			ChannelCode: channelCode,
			Symbology:   Symbology(channelCode),
			PackSize:    PackSize(target, packCount),
			// The day this stock belongs to, not the moment the label was
			// printed. A wall clock answers a different question and gets it
			// wrong every morning: the API runs in UTC, so a label printed
			// between 03:00 and 05:30 IST — inside the operating window — was
			// stamped with the previous day and went out on physical stock.
			PackDate:     packDate,
			Grade:        grade,
			Channel:      channelName,
			Footer:       footer,
			DefaultCount: 1,
		}
		if storeCode != nil {
			label.StoreCode = *storeCode
		}
		if price != nil {
			label.Price = *price
		}
		if packCount != nil && *packCount > 0 {
			label.DefaultCount = *packCount // FR-BAR-04 default
		}
		httpapi.WriteJSON(w, http.StatusOK, label)
	}
}

// createPrintJob records a queued job (count defaults to the line's pack
// count per FR-BAR-04); a reprintOfId marks the audited reprint (FR-BAR-07).
func createPrintJob(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		lineID, err := uuid.Parse(chi.URLParam(r, "lineID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid line id")
			return
		}
		var req struct {
			Count       *int       `json:"count"`
			ReprintOfID *uuid.UUID `json:"reprintOfId"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid body")
			return
		}
		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "print job failed")
			return
		}
		defer tx.Rollback(ctx)

		var packCount *int
		var channelID *uuid.UUID
		if err := tx.QueryRow(ctx, `
			SELECT pack_count, channel_id FROM work_order_lines
			WHERE tenant_id = current_tenant() AND id = $1`, lineID).Scan(&packCount, &channelID); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "work order line not found")
			return
		}
		count := 1
		if req.Count != nil && *req.Count > 0 {
			count = *req.Count
		} else if packCount != nil && *packCount > 0 {
			count = *packCount // FR-BAR-04 default
		}

		// FR-BAR-03/08: stamp the active label-template version of the line's
		// channel on the job, so a later template edit never rewrites history.
		var templateVersion int
		if channelID != nil {
			_ = tx.QueryRow(ctx, `
				SELECT COALESCE(MAX(version), 0) FROM label_templates
				WHERE tenant_id = current_tenant() AND channel_id = $1 AND active = TRUE`,
				*channelID).Scan(&templateVersion)
		}

		jobID := uuid.New()
		if _, err := tx.Exec(ctx, `
			INSERT INTO print_jobs (tenant_id, id, work_order_line_id, template_version, count, reprint_of_id, user_id)
			VALUES (current_tenant(), $1, $2, $3, $4, $5, $6)`,
			jobID, lineID, templateVersion, count, req.ReprintOfID, caller.UserID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "print job failed")
			return
		}
		// Labels printed, so the line advances packed -> labeled (FR-PCK-08).
		// Only from 'packed': a reprint of an already-segregated line must not
		// drag it back, and an unpacked line cannot become labeled.
		if _, err := tx.Exec(ctx, `
			UPDATE work_order_lines SET status = 'labeled'
			WHERE tenant_id = current_tenant() AND id = $1 AND status = 'packed'`,
			lineID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "print job failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "print job failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{"id": jobID, "count": count, "templateVersion": templateVersion})
	}
}

// listPrintJobs is the reprint audit trail (FR-BAR-07): every print and reprint
// for a line with the user, time, count, template version, and outcome, newest
// first. Read-level; a WriteOwn Packer sees only their own line's jobs.
func listPrintJobs(d modules.Deps) http.HandlerFunc {
	type job struct {
		ID              uuid.UUID `json:"id"`
		Count           int       `json:"count"`
		Status          string    `json:"status"`
		TemplateVersion int       `json:"templateVersion"`
		Reprint         bool      `json:"reprint"`
		By              *string   `json:"by"`
		At              time.Time `json:"at"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		lineID, err := uuid.Parse(chi.URLParam(r, "lineID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid line id")
			return
		}
		caller, _ := httpapi.IdentityFromContext(r.Context())
		ownFilter := uuid.Nil
		if httpapi.OwnOnly(r.Context()) {
			ownFilter = caller.UserID
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "print history failed")
			return
		}
		defer tx.Rollback(r.Context())

		rows, err := tx.Query(r.Context(), `
			SELECT j.id, j.count, j.status, j.template_version, (j.reprint_of_id IS NOT NULL), u.name, j.ts
			FROM print_jobs j
			JOIN work_order_lines l ON l.tenant_id = j.tenant_id AND l.id = j.work_order_line_id
			JOIN work_orders wo ON wo.tenant_id = l.tenant_id AND wo.id = l.work_order_id
			LEFT JOIN users u ON u.tenant_id = j.tenant_id AND u.id = j.user_id
			WHERE j.tenant_id = current_tenant() AND j.work_order_line_id = $1
			  AND ($2 = '00000000-0000-0000-0000-000000000000'::uuid OR wo.assigned_user_id = $2)
			ORDER BY j.ts DESC`, lineID, ownFilter)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "print history failed")
			return
		}
		defer rows.Close()
		out := []job{}
		for rows.Next() {
			var j job
			if err := rows.Scan(&j.ID, &j.Count, &j.Status, &j.TemplateVersion, &j.Reprint, &j.By, &j.At); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "print history failed")
				return
			}
			out = append(out, j)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"jobs": out})
	}
}

// jobOwner: a write_own role may update only jobs it created.
func jobOwner(d modules.Deps) rbac.OwnershipFn {
	return func(ctx context.Context) (bool, error) {
		id, ok := httpapi.IdentityFromContext(ctx)
		if !ok {
			return false, nil
		}
		jobID, err := uuid.Parse(chi.URLParamFromCtx(ctx, "jobID"))
		if err != nil {
			return false, nil
		}
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			return false, err
		}
		defer tx.Rollback(ctx)
		var owns bool
		err = tx.QueryRow(ctx, `
			SELECT EXISTS (SELECT 1 FROM print_jobs
			WHERE tenant_id = current_tenant() AND id = $1 AND user_id = $2)`,
			jobID, id.UserID).Scan(&owns)
		return owns && err == nil, err
	}
}

// updatePrintJob lets the app report the transport outcome; failed jobs stay
// visible for retry — never silently dropped (FR-BAR-06).
func updatePrintJob(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		jobID, err := uuid.Parse(chi.URLParam(r, "jobID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid job id")
			return
		}
		var req struct {
			Status string `json:"status"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil ||
			(req.Status != "printed" && req.Status != "failed") {
			httpapi.WriteError(w, http.StatusBadRequest, "status must be printed or failed")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "update failed")
			return
		}
		defer tx.Rollback(r.Context())
		tag, err := tx.Exec(r.Context(), `
			UPDATE print_jobs SET status = $2 WHERE tenant_id = current_tenant() AND id = $1`,
			jobID, req.Status)
		if err != nil || tag.RowsAffected() == 0 {
			httpapi.WriteError(w, http.StatusNotFound, "print job not found")
			return
		}
		if err := tx.Commit(r.Context()); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "update failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}
