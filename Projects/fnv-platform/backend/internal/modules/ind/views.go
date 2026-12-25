package ind

import (
	"encoding/json"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/modules/pur"
	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

func listIndents(d modules.Deps) http.HandlerFunc {
	type indent struct {
		ID             uuid.UUID       `json:"id"`
		ChannelCode    string          `json:"channelCode"`
		FulfilmentDate string          `json:"fulfilmentDate"`
		Source         string          `json:"source"`
		Status         string          `json:"status"`
		Summary        json.RawMessage `json:"summary"`
		CreatedAt      time.Time       `json:"createdAt"`
		CreatedByName  string          `json:"createdByName"`
		OpenQuarantine int             `json:"openQuarantine"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "indent list failed")
			return
		}
		defer tx.Rollback(r.Context())

		date := r.URL.Query().Get("date")
		rows, err := tx.Query(r.Context(), `
			SELECT i.id, c.code, i.fulfilment_date::text, i.source, i.status, i.import_summary, i.created_at, COALESCE(u.name, ''),
			       (SELECT COUNT(*) FROM quarantine_rows q
			        WHERE q.tenant_id = i.tenant_id AND q.indent_id = i.id AND q.status = 'open')
			FROM indents i
			JOIN channels c ON c.tenant_id = i.tenant_id AND c.id = i.channel_id
			LEFT JOIN users u ON u.tenant_id = i.tenant_id AND u.id = i.created_by
			WHERE i.tenant_id = current_tenant() AND ($1 = '' OR i.fulfilment_date = $1::date)
			ORDER BY i.created_at DESC LIMIT 100`, date)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "indent list failed")
			return
		}
		defer rows.Close()
		indents := []indent{}
		for rows.Next() {
			var in indent
			if err := rows.Scan(&in.ID, &in.ChannelCode, &in.FulfilmentDate, &in.Source, &in.Status,
				&in.Summary, &in.CreatedAt, &in.CreatedByName, &in.OpenQuarantine); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "indent list failed")
				return
			}
			indents = append(indents, in)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"indents": indents})
	}
}

// listPOs exposes the day's store-wise POs (invoicing picks from these).
func listPOs(d modules.Deps) http.HandlerFunc {
	type po struct {
		ID        uuid.UUID `json:"id"`
		StoreCode string    `json:"storeCode"`
		Channel   string    `json:"channel"`
		Lines     int       `json:"lines"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		date := r.URL.Query().Get("date")
		if date == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "date is required")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "po list failed")
			return
		}
		defer tx.Rollback(r.Context())
		rows, err := tx.Query(r.Context(), `
			SELECT p.id, s.store_code, c.code,
			       (SELECT COUNT(*) FROM po_lines pl WHERE pl.tenant_id = p.tenant_id AND pl.po_id = p.id)
			FROM pos p
			JOIN indents i ON i.tenant_id = p.tenant_id AND i.id = p.indent_id AND i.status = 'active'
			JOIN stores s ON s.tenant_id = p.tenant_id AND s.id = p.store_id
			JOIN channels c ON c.tenant_id = p.tenant_id AND c.id = i.channel_id
			WHERE p.tenant_id = current_tenant() AND i.fulfilment_date = $1::date AND p.status = 'active'
			ORDER BY c.code, s.store_code`, date)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "po list failed")
			return
		}
		defer rows.Close()
		out := []po{}
		for rows.Next() {
			var p po
			if err := rows.Scan(&p.ID, &p.StoreCode, &p.Channel, &p.Lines); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "po list failed")
				return
			}
			out = append(out, p)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"pos": out})
	}
}

// downloadFile returns the retained original upload, byte-identical
// (FR-IND-12).
func downloadFile(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		indentID, err := uuid.Parse(chi.URLParam(r, "indentID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid indent id")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "download failed")
			return
		}
		defer tx.Rollback(r.Context())

		var filename, mime string
		var bytes []byte
		err = tx.QueryRow(r.Context(), `
			SELECT f.filename, f.mime, f.bytes
			FROM indents i JOIN import_files f ON f.tenant_id = i.tenant_id AND f.id = i.source_file_id
			WHERE i.tenant_id = current_tenant() AND i.id = $1`, indentID).Scan(&filename, &mime, &bytes)
		if err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "no file retained for this indent")
			return
		}
		w.Header().Set("Content-Type", mime)
		w.Header().Set("Content-Disposition", `attachment; filename="`+filename+`"`)
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(bytes)
	}
}

// dayRequirement is the consolidated requirement per item across channels and
// stores in base UOM, live as imports and resolutions complete (FR-IND-09/10).
func dayRequirement(d modules.Deps) http.HandlerFunc {
	type line struct {
		ItemID    uuid.UUID         `json:"itemId"`
		NameEn    string            `json:"nameEn"`
		NameHi    string            `json:"nameHi"`
		BaseUOM   string            `json:"baseUom"`
		TotalQty  string            `json:"totalQty"`
		ByChannel map[string]string `json:"byChannel"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		date := r.URL.Query().Get("date")
		if date == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "date is required (yyyy-mm-dd)")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "requirement failed")
			return
		}
		defer tx.Rollback(r.Context())

		rows, err := tx.Query(r.Context(), `
			SELECT pl.item_id, it.name_en, it.name_hi,
			       COALESCE(NULLIF(pl.purchase_uom, ''), it.base_uom) AS buy_uom, c.code,
			       trim_scale(SUM(pl.base_qty))::text
			FROM po_lines pl
			JOIN pos p    ON p.tenant_id = pl.tenant_id AND p.id = pl.po_id AND p.status = 'active'
			JOIN indents i ON i.tenant_id = pl.tenant_id AND i.id = p.indent_id AND i.status = 'active'
			JOIN channels c ON c.tenant_id = pl.tenant_id AND c.id = i.channel_id
			JOIN items it  ON it.tenant_id = pl.tenant_id AND it.id = pl.item_id
			WHERE pl.tenant_id = current_tenant() AND i.fulfilment_date = $1::date
			-- One row per item PER UNIT (ADR 0007 rev 2), then per channel.
			GROUP BY pl.item_id, it.name_en, it.name_hi, buy_uom, c.code
			ORDER BY it.name_en, buy_uom`, date)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "requirement failed")
			return
		}
		defer rows.Close()

		// Keyed item+unit, not item: folding on the id alone would add 30
		// pieces of chilli to 5 kg of chilli and report 35 of nothing.
		byItem := map[string]*line{}
		order := []string{}
		for rows.Next() {
			var itemID uuid.UUID
			var nameEn, nameHi, buyUOM, channel, qty string
			if err := rows.Scan(&itemID, &nameEn, &nameHi, &buyUOM, &channel, &qty); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "requirement failed")
				return
			}
			key := itemID.String() + "/" + buyUOM
			l, ok := byItem[key]
			if !ok {
				l = &line{ItemID: itemID, NameEn: nameEn, NameHi: nameHi, BaseUOM: buyUOM,
					TotalQty: "0", ByChannel: map[string]string{}}
				byItem[key] = l
				order = append(order, key)
			}
			l.ByChannel[channel] = qty
			total, _ := dec.New(l.TotalQty)
			q, _ := dec.New(qty)
			l.TotalQty = total.Add(q).String()
		}
		rows.Close()

		var openQuarantine int
		if err := tx.QueryRow(r.Context(), `
			SELECT COUNT(*) FROM quarantine_rows q
			JOIN indents i ON i.tenant_id = q.tenant_id AND i.id = q.indent_id
			WHERE q.tenant_id = current_tenant() AND q.status = 'open'
			  AND i.fulfilment_date = $1::date AND i.status = 'active'`, date).Scan(&openQuarantine); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "requirement failed")
			return
		}

		lines := make([]line, 0, len(order))
		for _, id := range order {
			lines = append(lines, *byItem[id])
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"items":          lines,
			"openQuarantine": openQuarantine,
		})
	}
}

// manualIndent supports channels or days with no file (FR-IND-13); it
// participates in the requirement and purchase planning like an import.
func manualIndent(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ChannelID      uuid.UUID `json:"channelId"`
			FulfilmentDate string    `json:"fulfilmentDate"`
			Lines          []struct {
				StoreCode string    `json:"storeCode"`
				ItemID    uuid.UUID `json:"itemId"`
				Qty       string    `json:"qty"`
				UOM       string    `json:"uom"`
				Rate      *string   `json:"rate"`
			} `json:"lines"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.ChannelID == uuid.Nil || len(req.Lines) == 0 {
			httpapi.WriteError(w, http.StatusBadRequest, "channelId and lines are required")
			return
		}
		date, err := time.Parse("2006-01-02", req.FulfilmentDate)
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "fulfilmentDate must be yyyy-mm-dd")
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "manual indent failed")
			return
		}
		defer tx.Rollback(ctx)

		ch, err := loadChannel(ctx, tx, req.ChannelID)
		if err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "channel not found")
			return
		}
		indentID := uuid.New()
		if _, err := tx.Exec(ctx, `
			INSERT INTO indents (tenant_id, id, channel_id, fulfilment_date, source, created_by)
			VALUES (current_tenant(), $1, $2, $3, 'manual', $4)`,
			indentID, ch.ID, date, caller.UserID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "manual indent failed")
			return
		}

		type mline struct {
			store, item, qty, uom string
			rate                  *string
		}
		parsed := make([]mline, 0, len(req.Lines))
		for _, l := range req.Lines {
			q, err := dec.New(l.Qty)
			if err != nil || !q.IsPositive() {
				httpapi.WriteError(w, http.StatusBadRequest, "qty must be a positive number on every line")
				return
			}
			if l.Rate != nil {
				if r, err := dec.New(*l.Rate); err != nil || !r.IsPositive() {
					httpapi.WriteError(w, http.StatusBadRequest, "rate must be a positive number when given")
					return
				}
			}
			parsed = append(parsed, mline{l.StoreCode, l.ItemID.String(), q.String(), l.UOM, l.Rate})
		}

		pos := map[string]uuid.UUID{}
		for _, l := range parsed {
			storeID := uuid.Nil
			if err := tx.QueryRow(ctx, `
				SELECT id FROM stores WHERE tenant_id = current_tenant() AND channel_id = $1 AND store_code = $2`,
				ch.ID, l.store).Scan(&storeID); err != nil {
				storeID = uuid.New()
				if _, err := tx.Exec(ctx, `
					INSERT INTO stores (tenant_id, id, channel_id, store_code, name, auto_created)
					VALUES (current_tenant(), $1, $2, $3, $3, TRUE)`, storeID, ch.ID, l.store); err != nil {
					httpapi.WriteError(w, http.StatusInternalServerError, "manual indent failed")
					return
				}
			}
			poID, ok := pos[l.store]
			if !ok {
				poID = uuid.New()
				if _, err := tx.Exec(ctx, `
					INSERT INTO pos (tenant_id, id, indent_id, store_id)
					VALUES (current_tenant(), $1, $2, $3)`, poID, indentID, storeID); err != nil {
					httpapi.WriteError(w, http.StatusInternalServerError, "manual indent failed")
					return
				}
				pos[l.store] = poID
			}

			itemID := uuid.MustParse(l.item)
			var baseUOM string
			var conversions []byte
			var crateKg *dec.D
			if err := tx.QueryRow(ctx, `
				SELECT base_uom, uom_conversions, crate_kg FROM items
				WHERE tenant_id = current_tenant() AND id = $1`, itemID).Scan(&baseUOM, &conversions, &crateKg); err != nil {
				httpapi.WriteError(w, http.StatusBadRequest, "item not found on a line")
				return
			}
			qty := dec.MustNew(l.qty)
			baseQty, ok := toBase(qty, l.uom, baseUOM, conversions, crateKg)
			if !ok {
				httpapi.WriteError(w, http.StatusBadRequest, "unknown UOM "+l.uom+" for item")
				return
			}
			if _, err := tx.Exec(ctx, `
				INSERT INTO po_lines (tenant_id, id, po_id, item_id, channel_code, ordered_qty, uom, base_qty, rate)
				VALUES (current_tenant(), $1, $2, $3, 'MANUAL', $4, $5, $6, $7::numeric)`,
				uuid.New(), poID, itemID, qty, l.uom, baseQty, l.rate); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "manual indent failed")
				return
			}
		}
		// Same as a file import: the manual indent's demand must reach the buying
		// list without a separate "generate" click.
		if _, _, err := pur.GeneratePlanTx(ctx, tx, date.Format("2006-01-02")); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "indent saved but building the buying list failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "manual indent failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{"indentId": indentID})
	}
}

// requirementLines is the store-level drill behind a requirement row
// (FR-IND-10). The consolidated view answers "how much of this item does the
// day need"; this answers the next question a buyer always asks — "for which
// stores, and how much each" — which was modelled in po_lines but had no read
// path, so the store detail existed and could not be seen.
func requirementLines(d modules.Deps) http.HandlerFunc {
	type line struct {
		// The line's own id, so a correction has something to address. Without
		// it this view could show a wrong quantity and offer no way to fix it.
		ID          uuid.UUID `json:"id"`
		ItemID      uuid.UUID `json:"itemId"`
		ItemName    string    `json:"itemName"`
		StoreID     uuid.UUID `json:"storeId"`
		ChannelID   uuid.UUID `json:"channelId"`
		StoreCode   string    `json:"storeCode"`
		StoreName   string    `json:"storeName"`
		Channel     string    `json:"channel"`
		ChannelCode string    `json:"channelCode"`
		Qty         string    `json:"qty"`
		UOM         string    `json:"uom"`
		BaseQty     string    `json:"baseQty"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		date := r.URL.Query().Get("date")
		if date == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "date (yyyy-mm-dd) is required")
			return
		}
		// itemId is now optional: with one, this is the buyer's "which stores
		// asked for this?" drill-down it was built for; without one, it is the
		// day's whole order book, which is what an order list has to be before
		// any of it can be corrected.
		var itemFilter *uuid.UUID
		if raw := r.URL.Query().Get("itemId"); raw != "" {
			id, err := uuid.Parse(raw)
			if err != nil {
				httpapi.WriteError(w, http.StatusBadRequest, "itemId must be a uuid")
				return
			}
			itemFilter = &id
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "requirement drill failed")
			return
		}
		defer tx.Rollback(r.Context())

		rows, err := tx.Query(r.Context(), `
			SELECT pl.id, pl.item_id, it.name_en, p.store_id, c.id, s.store_code, s.name, c.name, c.code,
			       trim_scale(pl.ordered_qty)::text, pl.uom, trim_scale(pl.base_qty)::text
			FROM po_lines pl
			JOIN pos p      ON p.tenant_id = pl.tenant_id AND p.id = pl.po_id AND p.status = 'active'
			JOIN indents i  ON i.tenant_id = pl.tenant_id AND i.id = p.indent_id AND i.status = 'active'
			JOIN channels c ON c.tenant_id = pl.tenant_id AND c.id = i.channel_id
			JOIN stores s   ON s.tenant_id = p.tenant_id AND s.id = p.store_id
			JOIN items it   ON it.tenant_id = pl.tenant_id AND it.id = pl.item_id
			WHERE pl.tenant_id = current_tenant()
			  AND i.fulfilment_date = $1::date
			  AND ($2::uuid IS NULL OR pl.item_id = $2)
			ORDER BY it.name_en, c.code, s.store_code`, date, itemFilter)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "requirement drill failed")
			return
		}
		defer rows.Close()
		out := []line{}
		for rows.Next() {
			var l line
			// 12 cols / 12 scans.
			if err := rows.Scan(&l.ID, &l.ItemID, &l.ItemName, &l.StoreID, &l.ChannelID,
				&l.StoreCode, &l.StoreName, &l.Channel, &l.ChannelCode,
				&l.Qty, &l.UOM, &l.BaseQty); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "requirement drill failed")
				return
			}
			out = append(out, l)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"lines": out})
	}
}
