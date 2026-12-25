package httpapi

import (
	"net/http"
	"strings"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// handleRegisterDevice upserts the caller's FCM device token so the backend can
// push notifications to it. Idempotent: re-registering the same token re-binds
// it to the current user. Returns 204 on success.
func (d *Deps) handleRegisterDevice(w http.ResponseWriter, r *http.Request) {
	uid, ok := userID(r)
	if !ok {
		writeErr(w, http.StatusUnauthorized, "unauthorized", "no session")
		return
	}

	var body struct {
		Token    string `json:"token"`
		Platform string `json:"platform"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	body.Token = strings.TrimSpace(body.Token)
	if body.Token == "" {
		writeErr(w, http.StatusBadRequest, "invalid_token", "token is required")
		return
	}

	if err := d.St.Q.UpsertDeviceToken(r.Context(), db.UpsertDeviceTokenParams{
		UserID:   uid,
		Token:    body.Token,
		Platform: strPtr(strings.TrimSpace(body.Platform)),
	}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not register device")
		return
	}

	// Enrol the user in the retention push schedule the first time they register
	// a device. Best effort: a failure here must not fail token registration,
	// and the row is a no-op insert on every subsequent call.
	if err := d.St.Q.EnsureRetentionState(r.Context(), uid); err != nil {
		d.Log.Warn("retention: enrol failed", "err", err, "user", uid)
	}

	w.WriteHeader(http.StatusNoContent)
}

// handleAdminNotify broadcasts a push notification to every registered device.
// Gated by the internal-token middleware (X-Internal-Token).
func (d *Deps) handleAdminNotify(w http.ResponseWriter, r *http.Request) {
	if d.Push == nil {
		writeErr(w, http.StatusServiceUnavailable, "push_disabled", "push notifications are not configured")
		return
	}

	var body struct {
		Title string `json:"title"`
		Body  string `json:"body"`
		// Optional deep link. Without it this endpoint used SendToAll, which
		// passes data=nil, so every tap on an admin broadcast dead-ended on the
		// notification list instead of going anywhere.
		Link string `json:"link"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	body.Title = strings.TrimSpace(body.Title)
	body.Body = strings.TrimSpace(body.Body)
	body.Link = strings.TrimSpace(body.Link)
	if body.Title == "" && body.Body == "" {
		writeErr(w, http.StatusBadRequest, "invalid_request", "title or body is required")
		return
	}

	rows, err := d.St.Q.ListAllDeviceTokens(r.Context())
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load device tokens")
		return
	}
	tokens := make([]string, 0, len(rows))
	for _, dt := range rows {
		tokens = append(tokens, dt.Token)
	}
	if len(tokens) == 0 {
		writeJSON(w, http.StatusOK, map[string]any{"sent": 0, "failed": 0, "devices": 0})
		return
	}

	data := map[string]string{}
	if body.Link != "" {
		data["link"] = body.Link
	}
	res, err := d.Push.SendToAllRich(r.Context(), body.Title, body.Body, "", data, tokens)
	if err != nil {
		d.Log.Error("admin notify: fcm send failed", "err", err)
		writeErr(w, http.StatusBadGateway, "push_failed", "could not deliver notifications")
		return
	}
	d.pruneInvalidTokens(r.Context(), res, "admin_broadcast")

	writeJSON(w, http.StatusOK, map[string]any{
		"sent":    res.Success,
		"failed":  res.Failure,
		"devices": len(tokens),
	})
}
