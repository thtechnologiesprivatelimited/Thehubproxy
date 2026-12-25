package pck

// Supervisor-driven packing assignment.
//
// A supervisor is responsible for some item categories. They see the day's
// pooled work in those categories, filter it by channel and sort it, and hand
// individual items to packers a few at a time. The work order (one store's
// demand) is the grain that cannot be split: once any of its items is on a
// packer, the rest can only go to the same packer.

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

// callerCategories returns the categories the caller supervises. An empty slice
// means "unconfigured" — an admin, or a supervisor nobody has scoped yet — and
// callers treat that as "every category", the same way the packer rota treats a
// packer with no channels.
func callerCategories(ctx context.Context, tx pgx.Tx, userID uuid.UUID) ([]string, error) {
	rows, err := tx.Query(ctx, `
		SELECT category FROM supervisor_categories
		WHERE tenant_id = current_tenant() AND user_id = $1 ORDER BY category`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var c string
		if err := rows.Scan(&c); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// listSupervisorCategories powers the admin editor: every supervisor, the
// categories each one holds, and the full category vocabulary to choose from.
func listSupervisorCategories(d modules.Deps) http.HandlerFunc {
	type supervisor struct {
		UserID     uuid.UUID `json:"userId"`
		Name       string    `json:"name"`
		Categories []string  `json:"categories"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "supervisor categories failed")
			return
		}
		defer tx.Rollback(r.Context())

		// Everyone who holds the Supervisor role — primary or secondary (0031).
		rows, err := tx.Query(r.Context(), `
			SELECT u.id, u.name FROM users u
			WHERE u.tenant_id = current_tenant() AND u.status = 'active'
			  AND EXISTS (
			        SELECT 1 FROM roles ro
			        WHERE ro.tenant_id = u.tenant_id AND lower(ro.name) = 'supervisor'
			          AND (ro.id = u.role_id
			               OR EXISTS (SELECT 1 FROM user_roles ur
			                          WHERE ur.tenant_id = u.tenant_id
			                            AND ur.user_id = u.id AND ur.role_id = ro.id)))
			ORDER BY u.name`)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "supervisor categories failed")
			return
		}
		defer rows.Close()
		sups := []supervisor{}
		byID := map[uuid.UUID]int{}
		for rows.Next() {
			var s supervisor
			if err := rows.Scan(&s.UserID, &s.Name); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "supervisor categories failed")
				return
			}
			s.Categories = []string{}
			byID[s.UserID] = len(sups)
			sups = append(sups, s)
		}
		if err := rows.Err(); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "supervisor categories failed")
			return
		}

		cRows, err := tx.Query(r.Context(), `
			SELECT user_id, category FROM supervisor_categories
			WHERE tenant_id = current_tenant() ORDER BY category`)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "supervisor categories failed")
			return
		}
		defer cRows.Close()
		for cRows.Next() {
			var uid uuid.UUID
			var cat string
			if err := cRows.Scan(&uid, &cat); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "supervisor categories failed")
				return
			}
			if i, ok := byID[uid]; ok {
				sups[i].Categories = append(sups[i].Categories, cat)
			}
		}

		// The category vocabulary the picker offers — the same free-text values
		// the Items screen uses.
		categories := []string{}
		catRows, err := tx.Query(r.Context(), `
			SELECT DISTINCT category FROM items
			WHERE tenant_id = current_tenant() AND status = 'active' AND category <> ''
			ORDER BY category`)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "supervisor categories failed")
			return
		}
		defer catRows.Close()
		for catRows.Next() {
			var c string
			if err := catRows.Scan(&c); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "supervisor categories failed")
				return
			}
			categories = append(categories, c)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"supervisors": sups, "categories": categories})
	}
}

// setSupervisorCategories replaces the categories a supervisor holds. A full
// replace, not a delta: the editor sends the complete set, so the row set is
// simply made to match it.
func setSupervisorCategories(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		userID, err := uuid.Parse(chi.URLParam(r, "userID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid user id")
			return
		}
		var req struct {
			Categories []string `json:"categories"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid body")
			return
		}
		// Normalise: trim, drop blanks, de-duplicate.
		seen := map[string]bool{}
		cats := []string{}
		for _, c := range req.Categories {
			c = strings.TrimSpace(c)
			if c == "" || seen[c] {
				continue
			}
			seen[c] = true
			cats = append(cats, c)
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "supervisor categories failed")
			return
		}
		defer tx.Rollback(ctx)

		if _, err := tx.Exec(ctx, `
			DELETE FROM supervisor_categories
			WHERE tenant_id = current_tenant() AND user_id = $1`, userID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "supervisor categories failed")
			return
		}
		for _, c := range cats {
			if _, err := tx.Exec(ctx, `
				INSERT INTO supervisor_categories (tenant_id, user_id, category, created_by)
				VALUES (current_tenant(), $1, $2, $3)`, userID, c, caller.UserID); err != nil {
				httpapi.WriteError(w, http.StatusBadRequest, "supervisor categories failed; check the user")
				return
			}
		}
		if err := audit.Record(ctx, tx, caller.UserID, "packing.supervisor_categories_set", "user",
			userID.String(), nil, map[string]any{"categories": cats}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "supervisor categories failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "supervisor categories failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}

// assignable is the supervisor's Assign feed: the day's open packing lines in
// the categories they supervise, filtered by channel and sorted, each showing
// the packer it is already on (if any) so the supervisor can see what is left.
func assignable(d modules.Deps) http.HandlerFunc {
	type line struct {
		LineID             uuid.UUID  `json:"lineId"`
		WorkOrderID        uuid.UUID  `json:"workOrderId"`
		ItemName           string     `json:"itemName"`
		Category           string     `json:"category"`
		Grade              string     `json:"grade"`
		BaseUOM            string     `json:"baseUom"`
		TargetQty          string     `json:"targetQty"`
		StoreCode          *string    `json:"storeCode"`
		ChannelID          *uuid.UUID `json:"channelId"`
		ChannelName        *string    `json:"channelName"`
		Status             string     `json:"status"`
		AssignedPackerID   *uuid.UUID `json:"assignedPackerId"`
		AssignedPackerName *string    `json:"assignedPackerName"`
		// The packer the whole work order is bound to, if any — the exclusivity
		// lock. A line whose order is bound to someone else cannot be reassigned.
		WoPackerID *uuid.UUID `json:"woPackerId"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		date := r.URL.Query().Get("date")
		if date == "" {
			httpapi.WriteError(w, http.StatusBadRequest, "date is required")
			return
		}
		channel := strings.TrimSpace(r.URL.Query().Get("channel"))
		category := strings.TrimSpace(r.URL.Query().Get("category"))
		sortBy := r.URL.Query().Get("sort")

		caller, _ := httpapi.IdentityFromContext(r.Context())
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "assignable failed")
			return
		}
		defer tx.Rollback(r.Context())

		mine, err := callerCategories(r.Context(), tx, caller.UserID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "assignable failed")
			return
		}
		// nil categories array = unconfigured supervisor / admin = every category.
		var catFilter []string
		if len(mine) > 0 {
			catFilter = mine
		}

		// A–Z, quantity (largest first) or category-then-name. Whitelisted so the
		// sort key can never reach the SQL as untrusted text.
		orderBy := "i.name_en"
		switch sortBy {
		case "qty":
			orderBy = "l.target_qty DESC, i.name_en"
		case "category":
			orderBy = "i.category, i.name_en"
		}

		rows, err := tx.Query(r.Context(), `
			SELECT l.id, w.id, i.name_en, i.category, l.grade, i.base_uom,
			       trim_scale(l.target_qty)::text, s.store_code, l.channel_id, ch.name, l.status,
			       l.assigned_packer_id, pk.name, w.assigned_user_id
			FROM work_orders w
			JOIN work_order_lines l ON l.tenant_id = w.tenant_id AND l.work_order_id = w.id
			JOIN items i ON i.tenant_id = l.tenant_id AND i.id = l.item_id
			LEFT JOIN stores s ON s.tenant_id = l.tenant_id AND s.id = l.store_id
			LEFT JOIN channels ch ON ch.tenant_id = l.tenant_id AND ch.id = l.channel_id
			LEFT JOIN users pk ON pk.tenant_id = l.tenant_id AND pk.id = l.assigned_packer_id
			WHERE w.tenant_id = current_tenant() AND w.fulfilment_date = $1::date
			  AND w.status <> 'cancelled'
			  AND l.status IN ('assigned', 'in_progress')
			  AND ($2::text[] IS NULL OR i.category = ANY($2))
			  AND ($3 = '' OR i.category = $3)
			  AND ($4 = '' OR l.channel_id = $4::uuid)
			ORDER BY `+orderBy+`, l.id`, date, catFilter, category, channel)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "assignable failed")
			return
		}
		defer rows.Close()
		out := []line{}
		for rows.Next() {
			var l line
			if err := rows.Scan(&l.LineID, &l.WorkOrderID, &l.ItemName, &l.Category, &l.Grade, &l.BaseUOM,
				&l.TargetQty, &l.StoreCode, &l.ChannelID, &l.ChannelName, &l.Status,
				&l.AssignedPackerID, &l.AssignedPackerName, &l.WoPackerID); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "assignable failed")
				return
			}
			out = append(out, l)
		}
		if err := rows.Err(); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "assignable failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"lines": out})
	}
}

// assign hands the given lines to one packer. Items are the grain the supervisor
// selects; the work order is the grain that cannot be split — so a line whose
// order is already bound to a different packer is refused, naming the clash,
// rather than quietly splitting the order across two people.
func assign(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			PackerID uuid.UUID   `json:"packerId"`
			LineIDs  []uuid.UUID `json:"lineIds"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.PackerID == uuid.Nil || len(req.LineIDs) == 0 {
			httpapi.WriteError(w, http.StatusBadRequest, "packerId and lineIds are required")
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "assign failed")
			return
		}
		defer tx.Rollback(ctx)

		// The target must actually be a packer, or work would be handed to someone
		// with no packing screen and simply vanish from view.
		var isPacker bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (
				SELECT 1 FROM users u
				JOIN roles ro ON ro.tenant_id = u.tenant_id
				WHERE u.tenant_id = current_tenant() AND u.id = $1 AND u.status = 'active'
				  AND lower(ro.name) = 'packer'
				  AND (ro.id = u.role_id
				       OR EXISTS (SELECT 1 FROM user_roles ur
				                  WHERE ur.tenant_id = u.tenant_id
				                    AND ur.user_id = u.id AND ur.role_id = ro.id)))`,
			req.PackerID).Scan(&isPacker); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "assign failed")
			return
		}
		if !isPacker {
			httpapi.WriteError(w, http.StatusBadRequest, "that person is not a packer")
			return
		}

		// Lock the lines and their orders together so two supervisors cannot bind
		// the same order to two packers at once.
		type row struct {
			lineID   uuid.UUID
			woID     uuid.UUID
			status   string
			category string
			woPacker *uuid.UUID
		}
		rows, err := tx.Query(ctx, `
			SELECT l.id, l.work_order_id, l.status, i.category, w.assigned_user_id
			FROM work_order_lines l
			JOIN work_orders w ON w.tenant_id = l.tenant_id AND w.id = l.work_order_id
			JOIN items i ON i.tenant_id = l.tenant_id AND i.id = l.item_id
			WHERE l.tenant_id = current_tenant() AND l.id = ANY($1)
			  AND w.status <> 'cancelled'
			ORDER BY l.id
			FOR UPDATE OF l, w`, req.LineIDs)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "assign failed")
			return
		}
		var picked []row
		for rows.Next() {
			var x row
			if err := rows.Scan(&x.lineID, &x.woID, &x.status, &x.category, &x.woPacker); err != nil {
				rows.Close()
				httpapi.WriteError(w, http.StatusInternalServerError, "assign failed")
				return
			}
			picked = append(picked, x)
		}
		rows.Close()
		if len(picked) != len(req.LineIDs) {
			httpapi.WriteError(w, http.StatusNotFound, "one or more lines were not found")
			return
		}

		// A supervisor may only assign within the categories they hold (an empty
		// set = unconfigured/admin = any category).
		mine, err := callerCategories(ctx, tx, caller.UserID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "assign failed")
			return
		}
		if len(mine) > 0 {
			allowed := map[string]bool{}
			for _, c := range mine {
				allowed[c] = true
			}
			for _, x := range picked {
				if !allowed[x.category] {
					httpapi.WriteError(w, http.StatusForbidden,
						"you do not supervise the "+x.category+" category")
					return
				}
			}
		}

		// Exclusivity: every involved order must be free or already this packer's.
		for _, x := range picked {
			if x.status != "assigned" && x.status != "in_progress" {
				httpapi.WriteError(w, http.StatusConflict, "a selected item is already "+x.status)
				return
			}
			if x.woPacker != nil && *x.woPacker != req.PackerID {
				httpapi.WriteError(w, http.StatusConflict,
					"one of these items belongs to an order already being packed by someone else — "+
						"a work order cannot be split across two packers")
				return
			}
		}

		// Bind each involved order to this packer (idempotent where already bound)
		// and hand the selected lines over.
		boundWOs := map[uuid.UUID]bool{}
		for _, x := range picked {
			if !boundWOs[x.woID] {
				if _, err := tx.Exec(ctx, `
					UPDATE work_orders SET assigned_user_id = $2, updated_at = now()
					WHERE tenant_id = current_tenant() AND id = $1 AND assigned_user_id IS DISTINCT FROM $2`,
					x.woID, req.PackerID); err != nil {
					httpapi.WriteError(w, http.StatusInternalServerError, "assign failed")
					return
				}
				boundWOs[x.woID] = true
			}
		}
		tag, err := tx.Exec(ctx, `
			UPDATE work_order_lines SET assigned_packer_id = $2
			WHERE tenant_id = current_tenant() AND id = ANY($1)`, req.LineIDs, req.PackerID)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "assign failed")
			return
		}
		if err := audit.Record(ctx, tx, caller.UserID, "packing.assigned", "user",
			req.PackerID.String(), nil, map[string]any{"lines": len(req.LineIDs)}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "assign failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "assign failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"assigned": tag.RowsAffected()})
	}
}
