package httpapi

import (
	"context"
	"net/http"

	"github.com/google/uuid"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// notify writes a durable notification to the user's inbox and best-effort
// fans it out to their registered devices as an FCM push. Inbox first so the
// feed is the source of truth even when push is unconfigured or a token is
// stale. Safe to call from any handler; failures are logged, never fatal.
func (d *Deps) notify(ctx context.Context, uid uuid.UUID, kind, title, body, link string) {
	if _, err := d.St.Q.CreateNotification(ctx, db.CreateNotificationParams{
		UserID: uid, Kind: kind, Title: title, Body: body, Link: strPtr(link),
	}); err != nil {
		d.Log.Warn("notify: persist failed", "err", err, "user", uid)
		return
	}
	if d.Push == nil {
		return
	}
	rows, err := d.St.Q.ListUserDeviceTokens(ctx, uid)
	if err != nil || len(rows) == 0 {
		return
	}
	tokens := make([]string, 0, len(rows))
	for _, t := range rows {
		tokens = append(tokens, t.Token)
	}
	// Detach from the request lifecycle — delivery shouldn't hold the response.
	go func() {
		if _, err := d.Push.SendToAll(context.Background(), title, body, tokens); err != nil {
			d.Log.Warn("notify: push failed", "err", err)
		}
	}()
}

// pushToUser sends an FCM push to a user's devices WITHOUT writing a durable
// inbox row — used for chat messages (the realtime hub carries live delivery;
// push only wakes offline devices). Best-effort.
func (d *Deps) pushToUser(ctx context.Context, uid uuid.UUID, title, body string) {
	if d.Push == nil {
		return
	}
	rows, err := d.St.Q.ListUserDeviceTokens(ctx, uid)
	if err != nil || len(rows) == 0 {
		return
	}
	tokens := make([]string, 0, len(rows))
	for _, t := range rows {
		tokens = append(tokens, t.Token)
	}
	go func() {
		if _, err := d.Push.SendToAll(context.Background(), title, body, tokens); err != nil {
			d.Log.Warn("pushToUser: failed", "err", err)
		}
	}()
}

func notificationJSON(n db.Notification) map[string]any {
	return map[string]any{
		"id":         n.ID,
		"kind":       n.Kind,
		"title":      n.Title,
		"body":       n.Body,
		"link":       n.Link,
		"read":       n.ReadAt != nil,
		"created_at": n.CreatedAt,
	}
}

func (d *Deps) handleListNotifications(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	limit := queryInt(r, "limit", 50)
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	rows, err := d.St.Q.ListNotifications(r.Context(), db.ListNotificationsParams{UserID: uid, Limit: limit})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load notifications")
		return
	}
	unread, _ := d.St.Q.CountUnreadNotifications(r.Context(), uid)
	out := make([]map[string]any, 0, len(rows))
	for _, n := range rows {
		out = append(out, notificationJSON(n))
	}
	writeJSON(w, http.StatusOK, map[string]any{"notifications": out, "unread": unread})
}

func (d *Deps) handleNotificationsUnread(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	unread, err := d.St.Q.CountUnreadNotifications(r.Context(), uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not count notifications")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"unread": unread})
}

func (d *Deps) handleMarkNotificationRead(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	if err := d.St.Q.MarkNotificationRead(r.Context(), db.MarkNotificationReadParams{ID: id, UserID: uid}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not update notification")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (d *Deps) handleDeleteNotification(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	if err := d.St.Q.DeleteNotification(r.Context(), db.DeleteNotificationParams{ID: id, UserID: uid}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not delete notification")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (d *Deps) handleMarkAllNotificationsRead(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	if err := d.St.Q.MarkAllNotificationsRead(r.Context(), uid); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not update notifications")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// handleClearNotifications deletes the caller's entire notification inbox.
func (d *Deps) handleClearNotifications(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	if err := d.St.Q.DeleteAllNotifications(r.Context(), uid); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not clear notifications")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
