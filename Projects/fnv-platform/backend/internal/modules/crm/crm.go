// Package crm implements M18 (new scope): contacts, communication notes, and
// follow-up reminders attached to channels, stores, or vendors — kept
// deliberately light per the build plan.
package crm

import (
	"encoding/json"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/netsphere/fnv-platform/backend/internal/httpapi"
	"github.com/netsphere/fnv-platform/backend/internal/modules"
	"github.com/netsphere/fnv-platform/backend/internal/platform/rbac"
	"github.com/netsphere/fnv-platform/backend/internal/platform/tenancy"
)

func Register(reg *httpapi.Registrar, d modules.Deps) {
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/contacts", Module: rbac.CRM, Need: rbac.Read, Handler: listContacts(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/contacts", Module: rbac.CRM, Need: rbac.Write, Handler: createContact(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/crm/notes", Module: rbac.CRM, Need: rbac.Read, Handler: listNotes(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/crm/notes", Module: rbac.CRM, Need: rbac.Write, Handler: createNote(d)})
	reg.Handle(httpapi.Route{Method: http.MethodGet, Pattern: "/crm/reminders", Module: rbac.CRM, Need: rbac.Read, Handler: listReminders(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPost, Pattern: "/crm/reminders", Module: rbac.CRM, Need: rbac.Write, Handler: createReminder(d)})
	reg.Handle(httpapi.Route{Method: http.MethodPatch, Pattern: "/crm/reminders/{reminderID}", Module: rbac.CRM, Need: rbac.Write, Handler: patchReminder(d)})
}

func validEntity(t string, forNotes bool) bool {
	switch t {
	case "channel", "store", "vendor":
		return true
	case "contact":
		return forNotes
	}
	return false
}

func listContacts(d modules.Deps) http.HandlerFunc {
	type contact struct {
		ID         uuid.UUID `json:"id"`
		EntityType string    `json:"entityType"`
		EntityID   uuid.UUID `json:"entityId"`
		Name       string    `json:"name"`
		RoleTitle  string    `json:"roleTitle"`
		Phone      string    `json:"phone"`
		Email      string    `json:"email"`
		Notes      string    `json:"notes"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "contact list failed")
			return
		}
		defer tx.Rollback(r.Context())
		rows, err := tx.Query(r.Context(), `
			SELECT id, entity_type, entity_id, name, role_title, phone, email, notes
			FROM crm_contacts
			WHERE tenant_id = current_tenant() AND status = 'active'
			  AND ($1 = '' OR entity_type = $1)
			  AND ($2 = '' OR entity_id::text = $2)
			ORDER BY name LIMIT 500`,
			q.Get("entityType"), q.Get("entityId"))
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "contact list failed")
			return
		}
		defer rows.Close()
		out := []contact{}
		for rows.Next() {
			var c contact
			if err := rows.Scan(&c.ID, &c.EntityType, &c.EntityID, &c.Name, &c.RoleTitle, &c.Phone, &c.Email, &c.Notes); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "contact list failed")
				return
			}
			out = append(out, c)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"contacts": out})
	}
}

func createContact(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			EntityType string    `json:"entityType"`
			EntityID   uuid.UUID `json:"entityId"`
			Name       string    `json:"name"`
			RoleTitle  string    `json:"roleTitle"`
			Phone      string    `json:"phone"`
			Email      string    `json:"email"`
			Notes      string    `json:"notes"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Name == "" ||
			req.EntityID == uuid.Nil || !validEntity(req.EntityType, false) {
			httpapi.WriteError(w, http.StatusBadRequest, "entityType (channel|store|vendor), entityId, and name are required")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "contact create failed")
			return
		}
		defer tx.Rollback(r.Context())
		id := uuid.New()
		if _, err := tx.Exec(r.Context(), `
			INSERT INTO crm_contacts (tenant_id, id, entity_type, entity_id, name, role_title, phone, email, notes)
			VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8)`,
			id, req.EntityType, req.EntityID, req.Name, req.RoleTitle, req.Phone, req.Email, req.Notes); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "contact create failed")
			return
		}
		if err := tx.Commit(r.Context()); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "contact create failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{"id": id})
	}
}

func listNotes(d modules.Deps) http.HandlerFunc {
	type note struct {
		ID         uuid.UUID `json:"id"`
		EntityType string    `json:"entityType"`
		EntityID   uuid.UUID `json:"entityId"`
		Body       string    `json:"body"`
		AuthorName *string   `json:"authorName"`
		CreatedAt  time.Time `json:"createdAt"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "note list failed")
			return
		}
		defer tx.Rollback(r.Context())
		rows, err := tx.Query(r.Context(), `
			SELECT n.id, n.entity_type, n.entity_id, n.body, u.name, n.created_at
			FROM crm_notes n
			LEFT JOIN users u ON u.tenant_id = n.tenant_id AND u.id = n.author_id
			WHERE n.tenant_id = current_tenant()
			  AND ($1 = '' OR n.entity_type = $1)
			  AND ($2 = '' OR n.entity_id::text = $2)
			ORDER BY n.created_at DESC LIMIT 200`,
			q.Get("entityType"), q.Get("entityId"))
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "note list failed")
			return
		}
		defer rows.Close()
		out := []note{}
		for rows.Next() {
			var n note
			if err := rows.Scan(&n.ID, &n.EntityType, &n.EntityID, &n.Body, &n.AuthorName, &n.CreatedAt); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "note list failed")
				return
			}
			out = append(out, n)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"notes": out})
	}
}

func createNote(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			EntityType string    `json:"entityType"`
			EntityID   uuid.UUID `json:"entityId"`
			Body       string    `json:"body"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Body == "" ||
			req.EntityID == uuid.Nil || !validEntity(req.EntityType, true) {
			httpapi.WriteError(w, http.StatusBadRequest, "entityType, entityId, and body are required")
			return
		}
		caller, _ := httpapi.IdentityFromContext(r.Context())
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "note create failed")
			return
		}
		defer tx.Rollback(r.Context())
		id := uuid.New()
		if _, err := tx.Exec(r.Context(), `
			INSERT INTO crm_notes (tenant_id, id, entity_type, entity_id, body, author_id)
			VALUES (current_tenant(), $1, $2, $3, $4, $5)`,
			id, req.EntityType, req.EntityID, req.Body, caller.UserID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "note create failed")
			return
		}
		if err := tx.Commit(r.Context()); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "note create failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{"id": id})
	}
}

func listReminders(d modules.Deps) http.HandlerFunc {
	type reminder struct {
		ID           uuid.UUID `json:"id"`
		EntityType   string    `json:"entityType"`
		EntityID     uuid.UUID `json:"entityId"`
		Title        string    `json:"title"`
		DueAt        time.Time `json:"dueAt"`
		AssigneeName *string   `json:"assigneeName"`
		Status       string    `json:"status"`
		Overdue      bool      `json:"overdue"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "reminder list failed")
			return
		}
		defer tx.Rollback(r.Context())
		onlyOpen := r.URL.Query().Get("open") == "1"
		rows, err := tx.Query(r.Context(), `
			SELECT m.id, m.entity_type, m.entity_id, m.title, m.due_at, u.name, m.status,
			       (m.status = 'open' AND m.due_at < now())
			FROM crm_reminders m
			LEFT JOIN users u ON u.tenant_id = m.tenant_id AND u.id = m.assignee_id
			WHERE m.tenant_id = current_tenant() AND (NOT $1 OR m.status = 'open')
			ORDER BY m.status, m.due_at LIMIT 200`, onlyOpen)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "reminder list failed")
			return
		}
		defer rows.Close()
		out := []reminder{}
		for rows.Next() {
			var m reminder
			if err := rows.Scan(&m.ID, &m.EntityType, &m.EntityID, &m.Title, &m.DueAt, &m.AssigneeName, &m.Status, &m.Overdue); err != nil {
				httpapi.WriteError(w, http.StatusInternalServerError, "reminder list failed")
				return
			}
			out = append(out, m)
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"reminders": out})
	}
}

func createReminder(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			EntityType string     `json:"entityType"`
			EntityID   uuid.UUID  `json:"entityId"`
			Title      string     `json:"title"`
			DueAt      time.Time  `json:"dueAt"`
			AssigneeID *uuid.UUID `json:"assigneeId"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Title == "" ||
			req.EntityID == uuid.Nil || req.DueAt.IsZero() || !validEntity(req.EntityType, true) {
			httpapi.WriteError(w, http.StatusBadRequest, "entityType, entityId, title, and dueAt are required")
			return
		}
		caller, _ := httpapi.IdentityFromContext(r.Context())
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "reminder create failed")
			return
		}
		defer tx.Rollback(r.Context())
		id := uuid.New()
		if _, err := tx.Exec(r.Context(), `
			INSERT INTO crm_reminders (tenant_id, id, entity_type, entity_id, title, due_at, assignee_id, created_by)
			VALUES (current_tenant(), $1, $2, $3, $4, $5, $6, $7)`,
			id, req.EntityType, req.EntityID, req.Title, req.DueAt, req.AssigneeID, caller.UserID); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "reminder create failed")
			return
		}
		if err := tx.Commit(r.Context()); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "reminder create failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusCreated, map[string]any{"id": id})
	}
}

func patchReminder(d modules.Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		reminderID, err := uuid.Parse(chi.URLParam(r, "reminderID"))
		if err != nil {
			httpapi.WriteError(w, http.StatusBadRequest, "invalid reminder id")
			return
		}
		var req struct {
			Status string `json:"status"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || (req.Status != "done" && req.Status != "open") {
			httpapi.WriteError(w, http.StatusBadRequest, "status must be open or done")
			return
		}
		tx, err := tenancy.Begin(r.Context(), d.Pool)
		if err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "reminder update failed")
			return
		}
		defer tx.Rollback(r.Context())
		tag, err := tx.Exec(r.Context(), `
			UPDATE crm_reminders SET status = $2 WHERE tenant_id = current_tenant() AND id = $1`,
			reminderID, req.Status)
		if err != nil || tag.RowsAffected() == 0 {
			httpapi.WriteError(w, http.StatusNotFound, "reminder not found")
			return
		}
		if err := tx.Commit(r.Context()); err != nil {
			httpapi.WriteError(w, http.StatusInternalServerError, "reminder update failed")
			return
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}
