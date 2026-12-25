package pck

// Which channels each packer works.
//
// Packing used to be dealt out purely by weight, over everybody on shift, and
// the only way to keep a packer to one marketplace was to hand-build a work
// order picking a channel and a store on every line. That is the "lengthy and
// unnecessary" step the client asked us to remove: the channel belongs to the
// person, not to each line they happen to be handed.
//
// The set is edited as a whole — the screen sends every channel the packer
// should work — for the same reason the role set is (see usr/roles.go): it is
// what a checkbox list shows, and it makes the request idempotent instead of
// order-dependent when two admins save at once.
//
// Unlike roles, this does NOT bump perm_v. A packer's channels change what work
// is dealt to them tomorrow, not what their token is allowed to do; the app
// scopes by assigned_user_id exactly as before, so nobody needs signing out.

import (
	"encoding/json"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/audit"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

type packerRota struct {
	UserID uuid.UUID   `json:"userId"`
	Name   string      `json:"name"`
	Phone  string      `json:"phone"`
	Status string      `json:"status"`
	Roles  []string    `json:"roles"`
	Chans  []uuid.UUID `json:"channelIds"`
}

// listRota returns every packer with the channels they work.
//
// It lists people who hold the packer role in ANY of their roles, not only as
// their primary one — the same rule generation uses, so the screen cannot show
// a rota that differs from the one the generator honours.
func listRota(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "rota load failed")
			return
		}
		defer tx.Rollback(r.Context())

		rows, err := tx.Query(r.Context(), `
			SELECT u.id, u.name, u.phone, u.status,
			       ARRAY(SELECT ro2.name FROM roles ro2
			             WHERE ro2.tenant_id = u.tenant_id
			               AND (ro2.id = u.role_id
			                    OR EXISTS (SELECT 1 FROM user_roles ur2
			                               WHERE ur2.tenant_id = u.tenant_id
			                                 AND ur2.user_id = u.id AND ur2.role_id = ro2.id))
			             ORDER BY ro2.name),
			       ARRAY(SELECT pc.channel_id FROM packer_channels pc
			             WHERE pc.tenant_id = u.tenant_id AND pc.user_id = u.id)
			FROM users u
			WHERE u.tenant_id = current_tenant() AND u.status = 'active'
			  AND EXISTS (
			        SELECT 1 FROM roles ro
			        WHERE ro.tenant_id = u.tenant_id AND lower(ro.name) = 'packer'
			          AND (ro.id = u.role_id
			               OR EXISTS (SELECT 1 FROM user_roles ur
			                          WHERE ur.tenant_id = u.tenant_id
			                            AND ur.user_id = u.id AND ur.role_id = ro.id)))
			ORDER BY u.name`)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "rota load failed")
			return
		}
		defer rows.Close()
		out := []packerRota{}
		for rows.Next() {
			var p packerRota
			// 6 cols / 6 scans.
			if err := rows.Scan(&p.UserID, &p.Name, &p.Phone, &p.Status, &p.Roles, &p.Chans); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "rota load failed")
				return
			}
			out = append(out, p)
		}
		if rows.Err() != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "rota load failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"packers": out})
	}
}

// setRota replaces one packer's channel set.
func setRota(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		userID, err := uuid.Parse(chi.URLParam(r, "userID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid user id")
			return
		}
		var req struct {
			ChannelIDs []uuid.UUID `json:"channelIds"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "channelIds is required (send [] to clear)")
			return
		}

		caller, _ := httpapi.IdentityFromContext(r.Context())
		ctx := r.Context()
		tx, err := tenancy.Begin(ctx, d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "rota update failed")
			return
		}
		defer tx.Rollback(ctx)

		// The person must actually pack. Recording a channel against a driver
		// would put them in the rota without ever receiving work, and the
		// screen would show a coverage that generation does not honour.
		var isPacker bool
		if err := tx.QueryRow(ctx, `
			SELECT EXISTS (
				SELECT 1 FROM users u
				JOIN roles ro ON ro.tenant_id = u.tenant_id AND lower(ro.name) = 'packer'
				WHERE u.tenant_id = current_tenant() AND u.id = $1 AND u.status = 'active'
				  AND (ro.id = u.role_id
				       OR EXISTS (SELECT 1 FROM user_roles ur
				                  WHERE ur.tenant_id = u.tenant_id
				                    AND ur.user_id = u.id AND ur.role_id = ro.id)))`,
			userID).Scan(&isPacker); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "rota update failed")
			return
		}
		if !isPacker {
			httpapi.WriteError(w, http.StatusBadRequest,
				"this person does not hold the packer role, so channels cannot be assigned to them")
			return
		}

		// Replace as a set: delete then insert, deduplicated.
		if _, err := tx.Exec(ctx, `
			DELETE FROM packer_channels WHERE tenant_id = current_tenant() AND user_id = $1`,
			userID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "rota update failed")
			return
		}
		seen := map[uuid.UUID]bool{}
		for _, ch := range req.ChannelIDs {
			if ch == uuid.Nil || seen[ch] {
				continue
			}
			seen[ch] = true
			if _, err := tx.Exec(ctx, `
				INSERT INTO packer_channels (tenant_id, user_id, channel_id, created_by)
				VALUES (current_tenant(), $1, $2, $3)`, userID, ch, caller.UserID); err != nil {
				httpapi.WriteError(w, http.StatusBadRequest,
					"one of those channels does not exist")
				return
			}
		}

		if err := audit.Record(ctx, tx, caller.UserID, "packing.rota_set", "user", userID.String(),
			nil, map[string]any{"channelIds": req.ChannelIDs}); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "rota update failed")
			return
		}
		if err := tx.Commit(ctx); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "rota update failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "channels": len(seen)})
	}
}
