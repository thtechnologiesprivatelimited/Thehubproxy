package httpapi

import (
	"context"
	"net/http"

	"github.com/google/uuid"

	"github.com/netsphereofficial-jpg/bytebox-api/internal/push"
	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// notify writes a durable notification to the user's inbox and best-effort
// fans it out to their registered devices as an FCM push. Inbox first so the
// feed is the source of truth even when push is unconfigured or a token is
// stale. Safe to call from any handler; failures are logged, never fatal.
func (d *Deps) notify(ctx context.Context, uid uuid.UUID, kind, title, body, link string) {
	d.notifyRich(ctx, uid, kind, title, body, link, "")
}

// notifyRich is notify() with a tray thumbnail. imageURL must be a PUBLIC https
// URL: FCM downloads the image from Google's side and cannot send an auth
// header, so an authed URL silently yields a plain text notification. Pass ""
// for anything that has no natural image.
func (d *Deps) notifyRich(ctx context.Context, uid uuid.UUID, kind, title, body, link, imageURL string) {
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
	// The SAME link that goes into the inbox row must ride along in the push
	// data payload, under the "link" key the client's tap handler routes on.
	//
	// This was the deep-link bug: notify() persisted the link (so the in-app
	// inbox routed correctly) but sent the push through SendToAll, which passes
	// data=nil. Every tray tap therefore arrived with no link and fell back to
	// the notification list instead of the screen the notification was about.
	data := map[string]string{}
	if link != "" {
		data["link"] = link
	}
	// Detach from the request lifecycle — delivery shouldn't hold the response.
	go func() {
		res, err := d.Push.SendToAllRich(context.Background(), title, body, imageURL, data, tokens)
		if err != nil {
			d.Log.Warn("notify: push failed", "err", err)
			return
		}
		// Per-message outcomes were being thrown away: only a whole-batch error
		// was ever logged, so a rail that accepted every message and delivered
		// none looked identical to a healthy one. That is exactly how the
		// channel-post delivery gap stayed invisible — the counts existed in
		// SendResult and nothing ever read them. Quiet on the happy path.
		if res.Failure > 0 {
			d.Log.Warn("notify: partial delivery failure", "rail", "notify",
				"user", uid, "sent", res.Success, "failed", res.Failure,
				"reasons", res.ErrCounts)
		}
		d.pruneInvalidTokens(context.Background(), res, "notify")
	}()
}

// pruneInvalidTokens deletes the tokens FCM reported as permanently dead.
//
// Every send path needs this, not just the retention sweep. Pruning used to live
// only there, so with a token pool that churns hard (uninstalls show up as
// ~20% "unregistered" on a typical sweep) every other rail kept re-sending to
// devices that no longer exist, and reported them as attempts. Transient
// failures — quota, rate limit, unavailable — are deliberately left alone: those
// tokens are still good.
func (d *Deps) pruneInvalidTokens(ctx context.Context, res push.SendResult, rail string) {
	if len(res.InvalidTokens) == 0 {
		return
	}
	if err := d.St.Q.DeleteDeviceTokens(ctx, res.InvalidTokens); err != nil {
		d.Log.Warn("prune dead device tokens failed", "rail", rail, "err", err)
		return
	}
	d.Log.Info("pruned dead device tokens", "rail", rail, "count", len(res.InvalidTokens))
}

// pushToUser sends an FCM push to a user's devices WITHOUT writing a durable
// inbox row — used for chat messages (the realtime hub carries live delivery;
// push only wakes offline devices). Best-effort.
//
// link is the in-app destination for a tap (e.g. "/chat/<conversationID>"). It
// is required rather than optional: a chat push that lands the user on the
// notification list instead of the conversation they were messaged in is the
// whole complaint this parameter exists to fix. Pass "" only when there is
// genuinely nowhere to go.
func (d *Deps) pushToUser(ctx context.Context, uid uuid.UUID, title, body, link string) {
	d.pushToUserData(ctx, uid, title, body, link, nil)
}

// pushToUserData is pushToUser with extra data-payload keys (e.g. the sender
// name and group title a client needs to render the notification's route).
// "link" stays authoritative: an extra key can never overwrite it, because the
// tap handler routes on it and a collision would hijack the tap.
func (d *Deps) pushToUserData(ctx context.Context, uid uuid.UUID, title, body, link string, extra map[string]string) {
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
	data := map[string]string{}
	for k, v := range extra {
		if k != "link" && v != "" {
			data[k] = v
		}
	}
	if link != "" {
		data["link"] = link
	}
	go func() {
		res, err := d.Push.SendToAllRich(context.Background(), title, body, "", data, tokens)
		if err != nil {
			d.Log.Warn("pushToUser: failed", "err", err)
			return
		}
		d.pruneInvalidTokens(context.Background(), res, "chat")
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
