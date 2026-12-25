// Package pck implements M9: work orders allotted per packer, each line
// carrying exactly one grade (FR-GRD-09) and reserving that grade's stock
// (FR-PCK-03); packing enforces input = good + wastage + shortage
// (FR-PCK-04/06); packed goods move to the ledger's P bucket so the
// stock-vs-indent view and dispatch (B5) read from ledger sums alone.
// Packers see and write ONLY their own work orders (FR-PCK-11) via the
// write_own permission and the route ownership resolver.
package pck

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/dec"
	"github.com/netsphere/fnv-platform/backend/internal/platform/ledger"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenantcfg"
)

func Register(reg *httpapi.Registrar, d modules.Deps) {
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/work-orders", Module: rbac.PCK, Need: rbac.Full, Handler: createWorkOrder(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/work-orders", Module: rbac.PCK, Need: rbac.Read, Handler: listWorkOrders(d)})
	reg.Handle(httpapi.Route{
		Method: http.MethodPost, Pattern: "/work-order-lines/{lineID}/packing", Module: rbac.PCK, Need: rbac.Write,
		Owner:   LineOwner(d),
		Handler: recordPacking(d),
	})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/work-orders/{woID}/reassign", Module: rbac.PCK, Need: rbac.Full, Handler: reassign(d)})
	// Reopen a packed line for correction — undoes its packing (append-only
	// reversal) and returns it to editable, provided it has not been dispatched.
	reg.Handle(httpapi.Route{
		Method: http.MethodPost, Pattern: "/work-order-lines/{lineID}/reopen", Module: rbac.PCK, Need: rbac.Write,
		Owner:   LineOwner(d),
		Handler: reopenLine(d),
	})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/work-orders/{woID}/cancel", Module: rbac.PCK, Need: rbac.Full, Handler: cancelWorkOrder(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/packing/board", Module: rbac.PCK, Need: rbac.Full, Handler: board(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/packing/workers", Module: rbac.PCK, Need: rbac.Full, Handler: workers(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/packing/generate", Module: rbac.PCK, Need: rbac.Full, Handler: generatePlan(d)})
	// Which channels each packer works. Full, like the rest of the planning
	// surface: it decides who gets which marketplace's work.
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/packing/rota", Module: rbac.PCK, Need: rbac.Full, Handler: listRota(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPut, Pattern: "/packing/rota/{userID}", Module: rbac.PCK, Need: rbac.Full, Handler: setRota(d)})
	// Supervisor-driven assignment: which categories a supervisor holds, the
	// pool of work they may hand out, and the act of handing it to a packer.
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/packing/supervisor-categories", Module: rbac.PCK, Need: rbac.Full, Handler: listSupervisorCategories(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPut, Pattern: "/packing/supervisor-categories/{userID}", Module: rbac.PCK, Need: rbac.Full, Handler: setSupervisorCategories(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/packing/assignable", Module: rbac.PCK, Need: rbac.Full, Handler: assignable(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/packing/assign", Module: rbac.PCK, Need: rbac.Full, Handler: assign(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/packing/evidence", Module: rbac.PCK, Need: rbac.Read, Handler: packingEvidence(d)})
}

// packingEvidence lists packing runs that came up short or produced waste, with
// the packer's photo/video evidence (FR-PCK), so the admin can review the reason
// behind a number instead of trusting it blind. Range-scoped by the global date
// filter; all-time when no date is given.
func packingEvidence(d modules.Deps) http.HandlerFunc {
	type row struct {
		ID                 uuid.UUID  `json:"id"`
		NameEn             string     `json:"nameEn"`
		NameHi             string     `json:"nameHi"`
		WastageQty         string     `json:"wastageQty"`
		ShortageQty        string     `json:"shortageQty"`
		ReasonCode         string     `json:"reasonCode"`
		ShortageReasonCode string     `json:"shortageReasonCode"`
		MediaID            *uuid.UUID `json:"mediaId"`
		MediaKind          *string    `json:"mediaKind"`
		Packer             *string    `json:"packer"`
		TS                 time.Time  `json:"ts"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		f := modules.ParseDateFilter(r)
		caller, _ := httpapi.IdentityFromContext(r.Context())
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "packing evidence failed")
			return
		}
		defer tx.Rollback(r.Context())
		// A Packer holds WriteOwn, which grants read of THEIR records only.
		// Without this predicate the route returned every packer's quantities,
		// reason codes, evidence media and names to any packer token.
		ownFilter := uuid.Nil
		if httpapi.OwnOnly(r.Context()) {
			ownFilter = caller.UserID
		}
		rows, err := tx.Query(r.Context(), `
			SELECT pr.id, i.name_en, i.name_hi,
			       trim_scale(pr.wastage_qty)::text, trim_scale(pr.shortage_qty)::text,
			       pr.reason_code, pr.shortage_reason_code, pr.media_id, ma.kind, u.name, pr.ts
			FROM packing_records pr
			JOIN work_order_lines wol ON wol.tenant_id = pr.tenant_id AND wol.id = pr.work_order_line_id
			JOIN work_orders wo ON wo.tenant_id = wol.tenant_id AND wo.id = wol.work_order_id
			JOIN items i ON i.tenant_id = pr.tenant_id AND i.id = wol.item_id
			LEFT JOIN users u ON u.tenant_id = pr.tenant_id AND u.id = pr.packer_id
			LEFT JOIN media_assets ma ON ma.tenant_id = pr.tenant_id AND ma.id = pr.media_id
			WHERE pr.tenant_id = current_tenant()
			  AND (pr.wastage_qty > 0 OR pr.shortage_qty > 0)
			  AND ($1 = '' OR wo.fulfilment_date >= $1::date)
			  AND ($2 = '' OR wo.fulfilment_date <= $2::date)
			  AND ($3 = '00000000-0000-0000-0000-000000000000'::uuid OR pr.packer_id = $3)
			ORDER BY pr.ts DESC`, f.From, f.To, ownFilter)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "packing evidence failed")
			return
		}
		defer rows.Close()
		out := []row{}
		for rows.Next() {
			var e row
			if err := rows.Scan(&e.ID, &e.NameEn, &e.NameHi, &e.WastageQty, &e.ShortageQty,
				&e.ReasonCode, &e.ShortageReasonCode, &e.MediaID, &e.MediaKind, &e.Packer, &e.TS); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "packing evidence failed")
				return
			}
			out = append(out, e)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"records": out})
	}
}

// workers lists assignable active users (the Supervisor's picker when
// allotting work orders). Scoped under PCK so supervisors — who have no M16
// access — can still see names without reaching user management.
func workers(d modules.Deps) http.HandlerFunc {
	type worker struct {
		ID   uuid.UUID `json:"id"`
		Name string    `json:"name"`
		Role string    `json:"role"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "workers failed")
			return
		}
		defer tx.Rollback(r.Context())
		rows, err := tx.Query(r.Context(), `
			SELECT u.id, u.name, ro.name FROM users u
			JOIN roles ro ON ro.tenant_id = u.tenant_id AND ro.id = u.role_id
			WHERE u.tenant_id = current_tenant() AND u.status = 'active'
			  AND ro.name IN ('Packer', 'Supervisor')
			ORDER BY ro.name, u.name`)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "workers failed")
			return
		}
		defer rows.Close()
		out := []worker{}
		for rows.Next() {
			var wk worker
			if err := rows.Scan(&wk.ID, &wk.Name, &wk.Role); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "workers failed")
				return
			}
			out = append(out, wk)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"workers": out})
	}
}

// LineOwner resolves whether the caller is the packer this line was assigned to
// — the FR-PCK-11 guard for write_own roles. Assignment is now per item: a
// supervisor hands individual lines to a packer, so ownership is the line's own
// assigned_packer_id, not the work order's (a pooled order may hold lines that
// belong to no packer yet, and those are nobody's to pack).
func LineOwner(d modules.Deps) rbac.OwnershipFn {
	return func(ctx context.Context) (bool, error) {
		id, ok := httpapi.IdentityFromContext(ctx)
		if !ok {
			return false, nil
		}
		lineID, err := uuid.Parse(chi.URLParamFromCtx(ctx, "lineID"))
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
			SELECT EXISTS (SELECT 1 FROM work_order_lines l
			WHERE l.tenant_id = current_tenant() AND l.id = $1 AND l.assigned_packer_id = $2)`,
			lineID, id.UserID).Scan(&owns)
		return owns && err == nil, err
	}
}

// reservedFor returns open reservations (target − packed input) per item and
// grade; usable stock subtracts this (FR-PCK-03, FR-STK-08).
func ReservedFor(ctx context.Context, tx pgx.Tx, itemID uuid.UUID, grade string) (dec.D, error) {
	var reserved dec.D
	err := tx.QueryRow(ctx, `
		SELECT COALESCE(SUM(GREATEST(l.target_qty - COALESCE(p.consumed, 0), 0)), 0)
		FROM work_order_lines l
		LEFT JOIN (
			SELECT work_order_line_id, SUM(input_qty) AS consumed
			FROM packing_records WHERE tenant_id = current_tenant()
			GROUP BY work_order_line_id
		) p ON p.work_order_line_id = l.id
		WHERE l.tenant_id = current_tenant() AND l.item_id = $1 AND l.grade = $2
		  AND l.status IN ('assigned', 'in_progress')`,
		itemID, grade).Scan(&reserved)
	return reserved, err
}

func createWorkOrder(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			FulfilmentDate string    `json:"fulfilmentDate"`
			AssignedUserID uuid.UUID `json:"assignedUserId"`
			Lines          []struct {
				ItemID    uuid.UUID  `json:"itemId"`
				Grade     string     `json:"grade"`
				TargetQty string     `json:"targetQty"`
				PackCount *int       `json:"packCount"`
				ChannelID *uuid.UUID `json:"channelId"`
				StoreID   *uuid.UUID `json:"storeId"`
				// FR-PCK-02: labeling/dispatch instructions for the packer.
				PrepNotes string `json:"prepNotes"`
			} `json:"lines"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.AssignedUserID == uuid.Nil || len(req.Lines) == 0 {
			httpapi.WriteError(w, http.StatusBadRequest, "assignedUserId and lines are required")
			return
		}
		if _, err := time.Parse("2006-01-02", req.FulfilmentDate); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "fulfilmentDate must be yyyy-mm-dd")
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "work order failed")
			return
		}
		defer tx.Rollback(ctx)

		woID := uuid.New()
		if _, err := tx.Exec(ctx, `
			INSERT INTO work_orders (tenant_id, id, fulfilment_date, assigned_user_id, created_by)
			VALUES (current_tenant(), $1, $2::date, $3, $4)`,
			woID, req.FulfilmentDate, req.AssignedUserID, caller.UserID); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "work order failed; check the assignee")
			return
		}

		for i, l := range req.Lines {
			if l.Grade != "A" && l.Grade != "B" {
				httpapi.WriteError(w, http.StatusBadRequest, "grade must be A or B on every line (one grade per line)")
				return
			}
			target, err := dec.New(l.TargetQty)
			if err != nil || !target.IsPositive() {
				httpapi.WriteError(w, http.StatusBadRequest, "targetQty must be positive")
				return
			}
			target = dec.Qty(target)

			// The allotment may not exceed unreserved usable stock of that
			// grade (FR-PCK-03 keeps FR-STK-08 correct per grade).
			var balance dec.D
			if err := tx.QueryRow(ctx, `
				SELECT COALESCE((SELECT cached_balance FROM ledger_accounts
				WHERE tenant_id = current_tenant() AND kind = 'stock_item' AND key = $1), 0)`,
				l.ItemID.String()+"/"+l.Grade).Scan(&balance); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "work order failed")
				return
			}
			reserved, err := ReservedFor(ctx, tx, l.ItemID, l.Grade)
			if err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "work order failed")
				return
			}
			available := balance.Sub(reserved)
			if target.GreaterThan(available) {
				httpapi.WriteError(w, http.StatusConflict,
					"line "+itoa(i+1)+": only "+available.String()+" of grade "+l.Grade+" is unreserved (asked "+target.String()+")")
				return
			}

			if _, err := tx.Exec(ctx, `
				INSERT INTO work_order_lines (tenant_id, id, work_order_id, item_id, grade, target_qty, pack_count, channel_id, store_id, prep_notes, assigned_packer_id)
				VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
				uuid.New(), woID, l.ItemID, l.Grade, target, l.PackCount, l.ChannelID, l.StoreID,
				strings.TrimSpace(l.PrepNotes), req.AssignedUserID); err != nil {
				httpapi.WriteError(w, http.StatusBadRequest, "work order failed; check line references")
				return
			}
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "work order failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{"id": woID})
	}
}

// listWorkOrders: packers get only their own (OwnOnly from the permission
// middleware); supervisors and admins see everything for the date.
func listWorkOrders(d modules.Deps) http.HandlerFunc {
	type line struct {
		ID     uuid.UUID `json:"id"`
		ItemID uuid.UUID `json:"itemId"`
		NameEn string    `json:"nameEn"`
		NameHi string    `json:"nameHi"`
		// The unit every quantity on this line is in — the item's own. Never
		// sent before, so the packing screens printed a hardcoded "kg" and a
		// work order for 36 avocados read "36 kg".
		BaseUOM   string  `json:"baseUom"`
		Grade     string  `json:"grade"`
		TargetQty string  `json:"targetQty"`
		PackCount *int    `json:"packCount"`
		StoreCode *string `json:"storeCode"`
		Status    string  `json:"status"`
		PackedQty string  `json:"packedQty"`
		// UOM mode for packing: "kg" (weigh) or "pack" (count discrete SKUs). A
		// count-ordered item (Apple Royal Gala "2 units") must be packed by the
		// piece so the store gets what it sells; kgPerPack/unitsPerPack let the
		// app display packs and convert to kg for the ledger. kgPerPack is null
		// when a count item has no pack weight recorded yet.
		UomMode      string  `json:"uomMode"`
		KgPerPack    *string `json:"kgPerPack"`
		UnitsPerPack *int    `json:"unitsPerPack"`
		// The marketplace pack spec verbatim ("3Units(350-380g)") so the packer
		// sees pieces-per-pack AND the weight range, not just a count.
		PackLabel string `json:"packLabel"`
		// Catch-weight config (FR-ITM-15): when the item is sold by actual
		// weight, the packer's good_qty per pack should land within
		// nominalPackWeight ± weightVariancePct — the app flags it otherwise.
		CatchWeight       bool    `json:"catchWeight"`
		NominalPackWeight *string `json:"nominalPackWeight"`
		WeightVariancePct *string `json:"weightVariancePct"`
		// FR-PCK-09: open line with no packing activity past the tenant's idle
		// threshold. Not a status — the board shows it alongside one.
		AtRisk bool `json:"atRisk"`
		// FR-PCK-02: the packer needs the labeling target (channel AND store,
		// not store alone) and any dispatch prep instructions.
		ChannelName *string `json:"channelName"`
		PrepNotes   string  `json:"prepNotes"`
		// The item's category, and the packer this line was handed to (null while
		// still in the pool). The supervisor assigns by category and needs to see
		// who already holds each line.
		Category           string     `json:"category"`
		AssignedPackerID   *uuid.UUID `json:"assignedPackerId"`
		AssignedPackerName *string    `json:"assignedPackerName"`
		// The article this line packs for on its channel: the marketplace SKU
		// code and how much of the item's base unit one ordered pack is
		// (e.g. 0.265 kg). The phone divides target/packed by packQty to show
		// the count of PACKS the store ordered ("83 packs × 265 g") rather than
		// a kilogram figure, and groups lines that share (channel, item, pack
		// size) into one article across stores. Both null when the item has no
		// active link on the line's channel.
		ChannelCode *string `json:"channelCode"`
		PackQty     *string `json:"packQty"`
	}
	type workOrder struct {
		ID           uuid.UUID `json:"id"`
		AssignedName *string    `json:"assignedName"`
		AssignedID   *uuid.UUID `json:"assignedUserId"`
		Status       string    `json:"status"`
		Lines        []line    `json:"lines"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		date := r.URL.Query().Get("date")
		if date == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "date is required")
			return
		}
		caller, _ := httpapi.IdentityFromContext(r.Context())
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "list failed")
			return
		}
		defer tx.Rollback(r.Context())

		// Same idle threshold the board uses, so "at risk" means one thing.
		_, cfg, cfgErr := tenantcfg.Load(r.Context(), tx)
		if cfgErr != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "list failed")
			return
		}

		ownFilter := uuid.Nil
		if httpapi.OwnOnly(r.Context()) {
			ownFilter = caller.UserID
		}
		rows, err := tx.Query(r.Context(), `
			SELECT w.id, u.name, w.assigned_user_id, w.status,
			       l.id, l.item_id, i.name_en, i.name_hi, i.base_uom, l.grade,
			       trim_scale(l.target_qty)::text, l.pack_count, s.store_code, l.status,
			       trim_scale(COALESCE(p.good, 0))::text,
			       i.catch_weight,
			       -- This channel's own pack weight when it has one, the item's
			       -- otherwise. A work order is packed for ONE marketplace, and
			       -- they disagree about the same produce: 150-200 g on Blinkit
			       -- against 140-170 g on Flipkart for the same avocado. One
			       -- item-level figure covering both needs a tolerance so wide
			       -- it never flags anything.
			       COALESCE(icl.nominal_pack_weight, i.nominal_pack_weight)::text,
			       -- And the tolerance from the same place as the weight it
			       -- bounds: bottle gourd is 500 g ±20% on Blinkit and 500 g
			       -- ±5% on Flipkart. Pairing one channel's nominal with the
			       -- other's tolerance checks a spec neither marketplace set.
			       COALESCE(icl.weight_variance_pct, i.weight_variance_pct)::text,
			       i.uom_conversions, ch.name, l.prep_notes,
			       -- Cut & Process articles get their own packing category so the
			       -- packer can filter to just them. The signal is the product
			       -- code: a cut SKU is coded "CUT0001", "CUT0002"… regardless of
			       -- which item category it was filed under.
			       CASE WHEN i.product_code LIKE 'CUT%' THEN 'CUT' ELSE i.category END,
			       l.assigned_packer_id, pk.name,
			       icl.channel_code, trim_scale(icl.pack_qty)::text,
			       (l.status IN ('assigned', 'in_progress')
			        AND COALESCE(p.last_ts, w.created_at) < now() - make_interval(mins => $3)) AS at_risk
			FROM work_orders w
			-- LEFT: a pooled order has no packer bound yet, and it must still list.
			LEFT JOIN users u ON u.tenant_id = w.tenant_id AND u.id = w.assigned_user_id
			JOIN work_order_lines l ON l.tenant_id = w.tenant_id AND l.work_order_id = w.id
			JOIN items i ON i.tenant_id = w.tenant_id AND i.id = l.item_id
			LEFT JOIN users pk ON pk.tenant_id = w.tenant_id AND pk.id = l.assigned_packer_id
			LEFT JOIN stores s ON s.tenant_id = w.tenant_id AND s.id = l.store_id
			LEFT JOIN channels ch ON ch.tenant_id = w.tenant_id AND ch.id = l.channel_id
			LEFT JOIN item_channel_links icl
			       ON icl.tenant_id = w.tenant_id AND icl.item_id = l.item_id
			      AND icl.channel_id = l.channel_id AND icl.status = 'active'
			LEFT JOIN (
				SELECT work_order_line_id, SUM(good_qty) AS good, MAX(ts) AS last_ts
				FROM packing_records
				WHERE tenant_id = current_tenant() GROUP BY work_order_line_id
			) p ON p.work_order_line_id = l.id
			WHERE w.tenant_id = current_tenant() AND w.fulfilment_date = $1::date
			  AND w.status <> 'cancelled'
			  -- A packer (own-scoped) sees only the lines handed to them; a
			  -- supervisor sees every line, pooled or assigned.
			  AND ($2 = '00000000-0000-0000-0000-000000000000'::uuid OR l.assigned_packer_id = $2)
			ORDER BY w.created_at, l.id`, date, ownFilter, cfg.PackingIdleThresholdMinutes)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "list failed")
			return
		}
		defer rows.Close()
		byID := map[uuid.UUID]*workOrder{}
		var order []uuid.UUID
		for rows.Next() {
			var wo workOrder
			var l line
			var convRaw []byte
			// 27 columns selected, 27 Scan targets — keep these in lockstep.
			if err := rows.Scan(&wo.ID, &wo.AssignedName, &wo.AssignedID, &wo.Status,
				&l.ID, &l.ItemID, &l.NameEn, &l.NameHi, &l.BaseUOM, &l.Grade, &l.TargetQty, &l.PackCount,
				&l.StoreCode, &l.Status, &l.PackedQty,
				&l.CatchWeight, &l.NominalPackWeight, &l.WeightVariancePct, &convRaw,
				&l.ChannelName, &l.PrepNotes,
				&l.Category, &l.AssignedPackerID, &l.AssignedPackerName,
				&l.ChannelCode, &l.PackQty,
				&l.AtRisk); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "list failed")
				return
			}
			// Count-ordered items pack by the piece; weight items stay kg.
			l.UomMode = "kg"
			if len(convRaw) > 0 {
				var conv map[string]float64
				if err := json.Unmarshal(convRaw, &conv); err == nil {
					if kgPerPack, units, label, ok := packInfo(conv); ok {
						l.UomMode = "pack"
						u := units
						l.UnitsPerPack = &u
						l.PackLabel = label
						if kgPerPack > 0 {
							s := strconv.FormatFloat(kgPerPack, 'f', -1, 64)
							l.KgPerPack = &s
						}
					}
				}
			}
			existing, ok := byID[wo.ID]
			if !ok {
				wo.Lines = []line{}
				byID[wo.ID] = &wo
				order = append(order, wo.ID)
				existing = &wo
			}
			existing.Lines = append(existing.Lines, l)
		}
		out := make([]workOrder, 0, len(order))
		for _, id := range order {
			out = append(out, *byID[id])
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"workOrders": out})
	}
}

// recordPacking enforces input = good + wastage + shortage exactly
// (FR-PCK-04); wastage and shortage carry distinct reason semantics
// (FR-PCK-06). Ledger: −input from the line's grade, +good to the packed
// bucket (P); wastage feeds learning via wastage_records.
func recordPacking(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		lineID, err := uuid.Parse(chi.URLParam(r, "lineID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid line id")
			return
		}
		var req struct {
			InputQty           string `json:"inputQty"`
			GoodQty            string `json:"goodQty"`
			PacksProduced      int    `json:"packsProduced"`
			WastageQty         string `json:"wastageQty"`
			ShortageQty        string `json:"shortageQty"`
			ReasonCode         string `json:"reasonCode"`
			ShortageReasonCode string `json:"shortageReasonCode"`
			// Optional photo/video evidence for the wastage or shortage, uploaded
			// via POST /media first; the returned id is passed here.
			MediaID string `json:"mediaId"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid packing record")
			return
		}
		parse := func(s string) (dec.D, bool) {
			if s == "" {
				return dec.Zero, true
			}
			d, err := dec.New(s)
			return dec.Qty(d), err == nil && !d.IsNegative()
		}
		input, ok1 := parse(req.InputQty)
		good, ok2 := parse(req.GoodQty)
		waste, ok3 := parse(req.WastageQty)
		short, ok4 := parse(req.ShortageQty)
		if !ok1 || !ok2 || !ok3 || !ok4 || !input.IsPositive() {
			httpapi.WriteError(w, http.StatusBadRequest, "quantities must be non-negative and input positive")
			return
		}
		// The 5-in / 4-good / 1-waste rule: a mismatch blocks save.
		if !good.Add(waste).Add(short).Equal(input) {
			httpapi.WriteError(w, http.StatusBadRequest,
				"input "+input.String()+" must equal good + wastage + shortage (got "+good.Add(waste).Add(short).String()+")")
			return
		}
		if waste.IsPositive() && req.ReasonCode == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "reasonCode is required when recording wastage")
			return
		}
		if short.IsPositive() && req.ShortageReasonCode == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "shortageReasonCode is required when recording shortage")
			return
		}
		var mediaID *uuid.UUID
		if req.MediaID != "" {
			id, err := uuid.Parse(req.MediaID)
			if err != nil {
				httpapi.WriteError(w, http.StatusBadRequest, "invalid mediaId")
				return
			}
			mediaID = &id
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "packing failed")
			return
		}
		defer tx.Rollback(ctx)

		var itemID, woID uuid.UUID
		var grade, lineStatus string
		var target dec.D
		var isRecipe bool
		if err := tx.QueryRow(ctx, `
			SELECT l.item_id, l.work_order_id, l.grade, l.status, l.target_qty, i.is_recipe
			FROM work_order_lines l
			JOIN items i ON i.tenant_id = l.tenant_id AND i.id = l.item_id
			WHERE l.tenant_id = current_tenant() AND l.id = $1 FOR UPDATE OF l`,
			lineID).Scan(&itemID, &woID, &grade, &lineStatus, &target, &isRecipe); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "work order line not found")
			return
		}
		if lineStatus != "assigned" && lineStatus != "in_progress" {
			httpapi.WriteError(w, http.StatusConflict, "line is already "+lineStatus)
			return
		}

		recID := uuid.New()
		if _, err := tx.Exec(ctx, `
			INSERT INTO packing_records (tenant_id, id, work_order_line_id, input_qty, good_qty, packs_produced, wastage_qty, shortage_qty, reason_code, shortage_reason_code, packer_id, media_id)
			VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
			recID, lineID, input, good, req.PacksProduced, waste, short, req.ReasonCode, req.ShortageReasonCode, caller.UserID, mediaID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "packing failed")
			return
		}

		var postings []ledger.Posting
		if isRecipe {
			// A basket has no stock of its own: assembling one consumes its
			// components. Only baskets actually put together (good + wastage) draw
			// down components; a shortage is a basket that was never made, so it
			// consumes nothing. The basket itself is credited to its packed bucket
			// below like any other packed good.
			comps, err := recipeComponentsBase(ctx, tx, itemID)
			if err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "packing failed")
				return
			}
			assembled := good.Add(waste)
			for _, c := range comps {
				amt := dec.Qty(assembled.Mul(c.PerBasketBase))
				if !amt.IsPositive() {
					continue
				}
				// A cut-veg component is raw produce that usually never went
				// through grading — it arrives, is cut, and is packed. Its stock
				// therefore sits ungraded (U), and debiting <component>/A would hit
				// a zero balance and fail with "not enough grade A stock" even
				// though the raw material is on hand. So, exactly as the top-level
				// items do in generation (autoGradeForPacking), move as much
				// ungraded stock as this basket needs into the packing grade first.
				// Nothing is invented: if the component genuinely has no stock in
				// any bucket, the debit below still fails, which is correct — you
				// cannot cut produce you never received.
				if grade == "A" {
					if _, err := autoGradeForPacking(ctx, tx, caller.UserID, c.ItemID, amt); err != nil {
						httpapi.WriteError(w, http.StatusInternalServerError, "packing failed")
						return
					}
				}
				postings = append(postings, ledger.Posting{
					Account: ledger.Account{Kind: ledger.StockItem, Key: c.ItemID.String() + "/" + grade},
					Delta:   amt.Neg(), RefType: "basket_component_consumption", RefID: recID.String(), CreatedBy: caller.UserID,
				})
			}
		} else {
			postings = append(postings, ledger.Posting{
				Account: ledger.Account{Kind: ledger.StockItem, Key: itemID.String() + "/" + grade},
				Delta:   input.Neg(), RefType: "packing_consumption", RefID: recID.String(), CreatedBy: caller.UserID,
			})
		}
		if good.IsPositive() {
			postings = append(postings, ledger.Posting{
				Account: ledger.Account{Kind: ledger.StockItem, Key: itemID.String() + "/P"},
				Delta:   good, RefType: "packing_output", RefID: recID.String(),
				Meta: map[string]any{"grade": grade}, CreatedBy: caller.UserID,
			})
		}
		// A basket recorded as pure shortage assembles nothing and consumes
		// nothing, so there may be no postings at all — skip the ledger then.
		if len(postings) > 0 {
			if err := ledger.Post(ctx, tx, postings...); err != nil {
				var neg ledger.ErrNegativeBalance
				if errors.As(err, &neg) {
					httpapi.WriteError(w, http.StatusConflict, "not enough grade "+grade+" stock: "+neg.Current.String()+" available")
					return
				}
				httpapi.WriteError(w, http.StatusInternalServerError, "packing failed")
				return
			}
		}
		if waste.IsPositive() {
			if _, err := tx.Exec(ctx, `
				INSERT INTO wastage_records (tenant_id, id, source, ref_id, item_id, qty, media_id)
				VALUES (current_tenant(), $1, 'packing', $2, $3, $4, $5)`,
				uuid.New(), recID, itemID, waste, mediaID); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "packing failed")
				return
			}
		}

		// Line progresses to packed when cumulative input reaches the target;
		// segregation lines materialize then (FR-PCK-08, M11 handoff).
		var consumed dec.D
		if err := tx.QueryRow(ctx, `
			SELECT COALESCE(SUM(input_qty), 0) FROM packing_records
			WHERE tenant_id = current_tenant() AND work_order_line_id = $1`, lineID).Scan(&consumed); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "packing failed")
			return
		}
		newStatus := "in_progress"
		if !consumed.LessThan(target) {
			newStatus = "packed"
		}
		if _, err := tx.Exec(ctx, `
			UPDATE work_order_lines SET status = $2 WHERE tenant_id = current_tenant() AND id = $1`,
			lineID, newStatus); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "packing failed")
			return
		}
		if newStatus == "packed" {
			if err := materializeSegregation(ctx, tx, lineID); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "packing failed")
				return
			}
			// Roll the work order's own status up from its lines (FR-PCK-07): done
			// once every non-cancelled line is packed or beyond, in_progress while
			// any line is still open. A cancelled work order is left alone.
			// The times are stamped on the transition itself. started_at is set
			// once and never moved — the first crate is when packing began, and
			// a later one must not push the start forward. completed_at follows
			// the status: it is set when everything is packed and CLEARED again
			// if a later top-up reopens the order, so a work order can never
			// claim to have finished while it still has open lines.
			if _, err := tx.Exec(ctx, `
				UPDATE work_orders wo SET status = CASE
					WHEN NOT EXISTS (
						SELECT 1 FROM work_order_lines l
						WHERE l.tenant_id = wo.tenant_id AND l.work_order_id = wo.id
						  AND l.status NOT IN ('packed', 'labeled', 'segregated', 'cancelled'))
					THEN 'done' ELSE 'in_progress' END,
					started_at = COALESCE(wo.started_at, now()),
					completed_at = CASE
						WHEN NOT EXISTS (
							SELECT 1 FROM work_order_lines l
							WHERE l.tenant_id = wo.tenant_id AND l.work_order_id = wo.id
							  AND l.status NOT IN ('packed', 'labeled', 'segregated', 'cancelled'))
						THEN COALESCE(wo.completed_at, now()) ELSE NULL END,
					updated_at = now()
				WHERE wo.tenant_id = current_tenant() AND wo.status <> 'cancelled'
				  AND wo.id = (SELECT work_order_id FROM work_order_lines
				               WHERE tenant_id = current_tenant() AND id = $1)`, lineID); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "packing failed")
				return
			}
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "packing failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{"id": recID, "lineStatus": newStatus})
	}
}

// materializeSegregation creates the store-wise segregation line for a packed
// work-order line (grade carried, FR-SEG-01) when the line names a store.
func materializeSegregation(ctx context.Context, tx pgx.Tx, lineID uuid.UUID) error {
	if _, err := tx.Exec(ctx, `
		INSERT INTO segregation_lines (tenant_id, id, fulfilment_date, store_id, item_id, grade, work_order_line_id, packed_qty)
		SELECT current_tenant(), $2, w.fulfilment_date, l.store_id, l.item_id, l.grade, l.id,
		       (SELECT COALESCE(SUM(good_qty), 0) FROM packing_records p
		        WHERE p.tenant_id = l.tenant_id AND p.work_order_line_id = l.id)
		FROM work_order_lines l
		JOIN work_orders w ON w.tenant_id = l.tenant_id AND w.id = l.work_order_id
		WHERE l.tenant_id = current_tenant() AND l.id = $1 AND l.store_id IS NOT NULL`,
		lineID, uuid.New()); err != nil {
		return err
	}
	// The line has now moved to segregation, so advance its status (FR-PCK-08).
	// Only from packed/labeled: never regress a cancelled line, and never jump a
	// line that has not been packed yet.
	if _, err := tx.Exec(ctx, `
		UPDATE work_order_lines SET status = 'segregated'
		WHERE tenant_id = current_tenant() AND id = $1
		  AND status IN ('packed', 'labeled')
		  AND store_id IS NOT NULL`, lineID); err != nil {
		return err
	}
	// A store marked segregation-complete promises "everything for this store is
	// confirmed and ready to load". A newly packed line breaks that promise: it
	// arrives PENDING, and dispatch only loads CONFIRMED lines, so without this
	// the line is stranded while the store still shows a green Complete. Revoke
	// the completion so the supervisor re-confirms the new line and re-completes
	// — which is how the new item actually reaches the van.
	_, err := tx.Exec(ctx, `
		DELETE FROM segregation_completions
		WHERE tenant_id = current_tenant()
		  AND (fulfilment_date, store_id) IN (
		      SELECT w.fulfilment_date, l.store_id
		      FROM work_order_lines l
		      JOIN work_orders w ON w.tenant_id = l.tenant_id AND w.id = l.work_order_id
		      WHERE l.tenant_id = current_tenant() AND l.id = $1 AND l.store_id IS NOT NULL)`,
		lineID)
	return err
}

// reopenLine undoes the packing of a line so it can be corrected and packed
// again. Packing is append-only, so this does not delete the ledger history: it
// posts a compensating reversal of every stock movement the line's packing made
// (restoring what was consumed, removing what was output), then clears the
// line's own packing records and its segregation line and returns it to
// 'assigned'. Refused once the line has been dispatched — the goods have left,
// and unpacking a delivered line would be a fiction.
func reopenLine(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		lineID, err := uuid.Parse(chi.URLParam(r, "lineID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid line id")
			return
		}
		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "reopen failed")
			return
		}
		defer tx.Rollback(ctx)

		var woID uuid.UUID
		var status string
		if err := tx.QueryRow(ctx, `
			SELECT work_order_id, status FROM work_order_lines
			WHERE tenant_id = current_tenant() AND id = $1 FOR UPDATE`,
			lineID).Scan(&woID, &status); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "work order line not found")
			return
		}
		if status == "assigned" || status == "cancelled" {
			httpapi.WriteError(w, http.StatusConflict, "this line is not packed, so there is nothing to reopen")
			return
		}

		// The goods must not have left: a dispatched line cannot be unpacked.
		var dispatched bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (
				SELECT 1 FROM segregation_lines sl
				JOIN dispatch_lines dl ON dl.tenant_id = sl.tenant_id AND dl.segregation_line_id = sl.id
				WHERE sl.tenant_id = current_tenant() AND sl.work_order_line_id = $1)`,
			lineID).Scan(&dispatched); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "reopen failed")
			return
		}
		if dispatched {
			httpapi.WriteError(w, http.StatusConflict,
				"this line has already been dispatched — it cannot be edited")
			return
		}

		// Compensating reversal of every ledger movement this line's packing made,
		// whatever it consumed (a grade, or a basket's components) or output.
		lrows, err := tx.Query(ctx, `
			SELECT le.kind, le.key, trim_scale(le.delta)::text
			FROM ledger_entries le
			WHERE le.tenant_id = current_tenant()
			  AND le.ref_id IN (SELECT id::text FROM packing_records
			                    WHERE tenant_id = current_tenant() AND work_order_line_id = $1)`,
			lineID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "reopen failed")
			return
		}
		var postings []ledger.Posting
		for lrows.Next() {
			var kind, key, deltaStr string
			if err := lrows.Scan(&kind, &key, &deltaStr); err != nil {
				lrows.Close()
				httpapi.WriteError(w, http.StatusInternalServerError, "reopen failed")
				return
			}
			postings = append(postings, ledger.Posting{
				Account:   ledger.Account{Kind: ledger.Kind(kind), Key: key},
				Delta:     dec.MustNew(deltaStr).Neg(),
				RefType:   "packing_reopen", RefID: lineID.String(), CreatedBy: caller.UserID,
			})
		}
		lrows.Close()
		if len(postings) > 0 {
			if err := ledger.Post(ctx, tx, postings...); err != nil {
				var neg ledger.ErrNegativeBalance
				if errors.As(err, &neg) {
					httpapi.WriteError(w, http.StatusConflict,
						"cannot reopen — the packed stock has already been moved on")
					return
				}
				httpapi.WriteError(w, http.StatusInternalServerError, "reopen failed")
				return
			}
		}

		// The segregation line and wastage records this packing created go with it,
		// then the packing records themselves, so the line reads as unpacked.
		for _, q := range []string{
			`DELETE FROM segregation_lines WHERE tenant_id = current_tenant() AND work_order_line_id = $1`,
			`DELETE FROM wastage_records WHERE tenant_id = current_tenant() AND source = 'packing'
			 AND ref_id IN (SELECT id FROM packing_records WHERE tenant_id = current_tenant() AND work_order_line_id = $1)`,
			`DELETE FROM packing_records WHERE tenant_id = current_tenant() AND work_order_line_id = $1`,
			`UPDATE work_order_lines SET status = 'assigned' WHERE tenant_id = current_tenant() AND id = $1`,
		} {
			if _, err := tx.Exec(ctx, q, lineID); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "reopen failed")
				return
			}
		}
		// A work order that had finished is no longer done once a line reopens.
		if _, err := tx.Exec(ctx, `
			UPDATE work_orders SET status = 'in_progress', completed_at = NULL, updated_at = now()
			WHERE tenant_id = current_tenant() AND id = $1 AND status = 'done'`, woID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "reopen failed")
			return
		}
		if err := audit.Record(ctx, tx, caller.UserID, "packing.reopened", "work_order_line",
			lineID.String(), nil, nil); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "reopen failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "reopen failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "lineStatus": "assigned"})
	}
}

// reassign moves the OPEN remainder to another packer; completed work stays
// attributed to the original (FR-PCK-07).
func reassign(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		woID, err := uuid.Parse(chi.URLParam(r, "woID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid work order id")
			return
		}
		var req struct {
			ToUserID uuid.UUID `json:"toUserId"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.ToUserID == uuid.Nil {
			httpapi.WriteError(w, http.StatusBadRequest, "toUserId is required")
			return
		}
		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "reassign failed")
			return
		}
		defer tx.Rollback(ctx)

		var date string
		if err := tx.QueryRow(ctx, `
			SELECT fulfilment_date::text FROM work_orders
			WHERE tenant_id = current_tenant() AND id = $1 AND status <> 'cancelled' FOR UPDATE`,
			woID).Scan(&date); err != nil {
			httpapi.WriteError(w, http.StatusNotFound, "work order not found")
			return
		}
		newWO := uuid.New()
		if _, err := tx.Exec(ctx, `
			INSERT INTO work_orders (tenant_id, id, fulfilment_date, assigned_user_id, reassigned_from_id, created_by)
			VALUES (current_tenant(), $1, $2::date, $3, $4, $5)`,
			newWO, date, req.ToUserID, woID, caller.UserID); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "reassign failed; check the assignee")
			return
		}
		// Untouched lines move wholesale, and are re-owned by the new packer.
		tag, err := tx.Exec(ctx, `
			UPDATE work_order_lines SET work_order_id = $2, assigned_packer_id = $3
			WHERE tenant_id = current_tenant() AND work_order_id = $1 AND status = 'assigned'
			  AND NOT EXISTS (SELECT 1 FROM packing_records p
			                  WHERE p.tenant_id = tenant_id AND p.work_order_line_id = work_order_lines.id)`,
			woID, newWO, req.ToUserID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "reassign failed")
			return
		}
		// FR-PCK-07: a partially packed line SPLITS — only the open remainder
		// moves. The original keeps the packed quantity so the first packer
		// retains attribution for the work they did, and its target shrinks to
		// what they actually consumed so it no longer reserves the remainder.
		// Previously the whole line stayed put, so "reassign the open remainder"
		// moved nothing at all for the one line that mattered.
		var split int64
		rows, err := tx.Query(ctx, `
			SELECT l.id, l.item_id, l.grade, l.target_qty, l.pack_count, l.channel_id,
			       l.store_id, l.prep_notes, COALESCE(p.consumed, 0)
			FROM work_order_lines l
			LEFT JOIN (
				SELECT work_order_line_id, SUM(input_qty) AS consumed
				FROM packing_records WHERE tenant_id = current_tenant()
				GROUP BY work_order_line_id
			) p ON p.work_order_line_id = l.id
			WHERE l.tenant_id = current_tenant() AND l.work_order_id = $1
			  AND l.status IN ('assigned', 'in_progress')
			  AND COALESCE(p.consumed, 0) > 0
			  AND l.target_qty > COALESCE(p.consumed, 0)`, woID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "reassign failed")
			return
		}
		type partial struct {
			id, itemID         uuid.UUID
			grade, prepNotes   string
			target, consumed   dec.D
			packCount          *int
			channelID, storeID *uuid.UUID
		}
		var partials []partial
		for rows.Next() {
			var pl partial
			if err := rows.Scan(&pl.id, &pl.itemID, &pl.grade, &pl.target, &pl.packCount,
				&pl.channelID, &pl.storeID, &pl.prepNotes, &pl.consumed); err != nil {
				rows.Close()
				httpapi.WriteError(w, http.StatusInternalServerError, "reassign failed")
				return
			}
			partials = append(partials, pl)
		}
		rows.Close()
		for _, pl := range partials {
			remainder := dec.Qty(pl.target.Sub(pl.consumed))
			if !remainder.IsPositive() {
				continue
			}
			if _, err := tx.Exec(ctx, `
				INSERT INTO work_order_lines (tenant_id, id, work_order_id, item_id, grade,
					target_qty, pack_count, channel_id, store_id, prep_notes, assigned_packer_id)
				VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
				uuid.New(), newWO, pl.itemID, pl.grade, remainder, pl.packCount,
				pl.channelID, pl.storeID, pl.prepNotes, req.ToUserID); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "reassign failed")
				return
			}
			// The original now targets exactly what it packed: done, and no
			// longer holding a reservation for work it will not do.
			if _, err := tx.Exec(ctx, `
				UPDATE work_order_lines SET target_qty = $2, status = 'packed'
				WHERE tenant_id = current_tenant() AND id = $1`,
				pl.id, dec.Qty(pl.consumed)); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "reassign failed")
				return
			}
			split++
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "reassign failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"newWorkOrderId": newWO,
			"movedLines":     tag.RowsAffected(),
			"splitLines":     split,
		})
	}
}

// board is the supervisor's live view (FR-PCK-10): per-worker progress and
// lines idle past the threshold.
func board(d modules.Deps) http.HandlerFunc {
	type worker struct {
		UserID    uuid.UUID `json:"userId"`
		Name      string    `json:"name"`
		Target    string    `json:"target"`
		Packed    string    `json:"packed"`
		OpenLines int       `json:"openLines"`
		AtRisk    int       `json:"atRisk"`
	}
	// An item still in the pool: handed to no packer. hasSupervisor says whether
	// any supervisor is even responsible for its category — false means nobody
	// owns it at all, which is the case the admin board exists to surface.
	type orphan struct {
		LineID        uuid.UUID `json:"lineId"`
		ItemName      string    `json:"itemName"`
		Category      string    `json:"category"`
		BaseUOM       string    `json:"baseUom"`
		TargetQty     string    `json:"targetQty"`
		StoreCode     *string   `json:"storeCode"`
		ChannelName   *string   `json:"channelName"`
		HasSupervisor bool      `json:"hasSupervisor"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		date := r.URL.Query().Get("date")
		if date == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "date is required")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "board failed")
			return
		}
		defer tx.Rollback(r.Context())

		_, cfg, cfgErr := tenantcfg.Load(r.Context(), tx)
		if cfgErr != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "board failed")
			return
		}
		// Progress is per PACKER the lines were handed to (assigned_packer_id),
		// not per work order: assignment is item-level now, and a pooled order's
		// lines can belong to different packers or to nobody.
		rows, err := tx.Query(r.Context(), `
			SELECT l.assigned_packer_id, u.name,
			       trim_scale(SUM(l.target_qty))::text,
			       trim_scale(COALESCE(SUM(p.good), 0))::text,
			       COUNT(*) FILTER (WHERE l.status IN ('assigned', 'in_progress')),
			       COUNT(*) FILTER (WHERE l.status IN ('assigned', 'in_progress')
			           AND COALESCE(p.last_ts, w.created_at) < now() - make_interval(mins => $2))
			FROM work_orders w
			JOIN work_order_lines l ON l.tenant_id = w.tenant_id AND l.work_order_id = w.id
			JOIN users u ON u.tenant_id = l.tenant_id AND u.id = l.assigned_packer_id
			LEFT JOIN (
				SELECT work_order_line_id, SUM(good_qty) AS good, MAX(ts) AS last_ts
				FROM packing_records WHERE tenant_id = current_tenant()
				GROUP BY work_order_line_id
			) p ON p.work_order_line_id = l.id
			WHERE w.tenant_id = current_tenant() AND w.fulfilment_date = $1::date AND w.status <> 'cancelled'
			GROUP BY l.assigned_packer_id, u.name
			ORDER BY u.name`, date, cfg.PackingIdleThresholdMinutes)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "board failed")
			return
		}
		defer rows.Close()
		out := []worker{}
		for rows.Next() {
			var wk worker
			if err := rows.Scan(&wk.UserID, &wk.Name, &wk.Target, &wk.Packed, &wk.OpenLines, &wk.AtRisk); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "board failed")
				return
			}
			out = append(out, wk)
		}

		// Items still in the pool — handed to no packer. Shown on the admin board
		// so nothing sits unpacked because no supervisor picked it up (or because
		// no supervisor is responsible for its category at all).
		orphans := []orphan{}
		oRows, err := tx.Query(r.Context(), `
			SELECT l.id, i.name_en, i.category, i.base_uom, trim_scale(l.target_qty)::text,
			       s.store_code, ch.name,
			       EXISTS (SELECT 1 FROM supervisor_categories sc
			               WHERE sc.tenant_id = current_tenant() AND sc.category = i.category)
			FROM work_orders w
			JOIN work_order_lines l ON l.tenant_id = w.tenant_id AND l.work_order_id = w.id
			JOIN items i ON i.tenant_id = l.tenant_id AND i.id = l.item_id
			LEFT JOIN stores s ON s.tenant_id = l.tenant_id AND s.id = l.store_id
			LEFT JOIN channels ch ON ch.tenant_id = l.tenant_id AND ch.id = l.channel_id
			WHERE w.tenant_id = current_tenant() AND w.fulfilment_date = $1::date
			  AND w.status <> 'cancelled' AND l.assigned_packer_id IS NULL
			  AND l.status IN ('assigned', 'in_progress')
			ORDER BY (EXISTS (SELECT 1 FROM supervisor_categories sc
			                  WHERE sc.tenant_id = current_tenant() AND sc.category = i.category)),
			         i.category, i.name_en`, date)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "board failed")
			return
		}
		defer oRows.Close()
		for oRows.Next() {
			var o orphan
			if err := oRows.Scan(&o.LineID, &o.ItemName, &o.Category, &o.BaseUOM, &o.TargetQty,
				&o.StoreCode, &o.ChannelName, &o.HasSupervisor); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "board failed")
				return
			}
			orphans = append(orphans, o)
		}

		// Each worker's target already sums across items, so it is only a
		// quantity in one unit when the whole day is in one unit. Report the
		// distinct bases and let the caller decide what it may honestly print;
		// a total spanning kg and piece must not be labelled either.
		bases := []string{}
		bRows, err := tx.Query(r.Context(), `
			SELECT DISTINCT i.base_uom
			FROM work_orders w
			JOIN work_order_lines l ON l.tenant_id = w.tenant_id AND l.work_order_id = w.id
			JOIN items i ON i.tenant_id = l.tenant_id AND i.id = l.item_id
			WHERE w.tenant_id = current_tenant() AND w.fulfilment_date = $1::date
			  AND w.status <> 'cancelled'
			ORDER BY i.base_uom`, date)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "board failed")
			return
		}
		defer bRows.Close()
		for bRows.Next() {
			var b string
			if err := bRows.Scan(&b); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "board failed")
				return
			}
			bases = append(bases, b)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"workers": out, "unassigned": orphans, "bases": bases})
	}
}

func itoa(n int) string {
	b, _ := json.Marshal(n)
	return string(b)
}
