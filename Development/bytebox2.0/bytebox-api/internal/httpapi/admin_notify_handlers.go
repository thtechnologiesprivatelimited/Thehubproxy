package httpapi

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/hibiken/asynq"

	"github.com/netsphereofficial-jpg/bytebox-api/internal/notify"
	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

var validCampaignKinds = map[string]bool{
	"info": true, "upload": true, "share": true,
	"storage": true, "referral": true, "system": true,
}

var validSegments = map[string]bool{
	"all": true, "plan:free": true, "plan:premium": true, "users": true,
}

func campaignJSON(c db.NotificationCampaign) map[string]any {
	return map[string]any{
		"id":              c.ID,
		"title":           c.Title,
		"body":            c.Body,
		"image_url":       c.ImageUrl,
		"link":            c.Link,
		"kind":            c.Kind,
		"segment":         c.Segment,
		"target_user_ids": c.TargetUserIds,
		"status":          c.Status,
		"scheduled_at":    c.ScheduledAt,
		"recipients":      c.Recipients,
		"sent_count":      c.SentCount,
		"failed_count":    c.FailedCount,
		"created_at":      c.CreatedAt,
		"updated_at":      c.UpdatedAt,
		"sent_at":         c.SentAt,
	}
}

// campaignFields is the validated, normalized payload shared by create + update.
type campaignFields struct {
	Title         string
	Body          string
	ImageURL      *string
	Link          *string
	Kind          string
	Segment       string
	TargetUserIDs []uuid.UUID
}

// decodeCampaignBody parses and validates the composer payload (everything
// except the action/scheduling, which the caller handles).
func decodeCampaignBody(w http.ResponseWriter, r *http.Request) (campaignFields, struct {
	Action      string
	ScheduledAt string
}, bool) {
	var body struct {
		Title         string   `json:"title"`
		Body          string   `json:"body"`
		ImageURL      string   `json:"image_url"`
		Link          string   `json:"link"`
		Kind          string   `json:"kind"`
		Segment       string   `json:"segment"`
		TargetUserIDs []string `json:"target_user_ids"`
		Action        string   `json:"action"`
		ScheduledAt   string   `json:"scheduled_at"`
	}
	var meta struct {
		Action      string
		ScheduledAt string
	}
	if !readJSON(w, r, &body) {
		return campaignFields{}, meta, false
	}

	f := campaignFields{
		Title:    strings.TrimSpace(body.Title),
		Body:     strings.TrimSpace(body.Body),
		ImageURL: strPtr(strings.TrimSpace(body.ImageURL)),
		Link:     strPtr(strings.TrimSpace(body.Link)),
		Kind:     strings.TrimSpace(body.Kind),
		Segment:  strings.TrimSpace(body.Segment),
	}
	if f.Title == "" {
		writeErr(w, http.StatusBadRequest, "invalid_request", "title is required")
		return f, meta, false
	}
	if f.Kind == "" {
		f.Kind = "system"
	}
	if !validCampaignKinds[f.Kind] {
		writeErr(w, http.StatusBadRequest, "invalid_request", "unknown notification kind")
		return f, meta, false
	}
	if f.Segment == "" {
		f.Segment = "all"
	}
	if !validSegments[f.Segment] {
		writeErr(w, http.StatusBadRequest, "invalid_request", "unknown segment")
		return f, meta, false
	}
	// HTTP(S)-only media/links so the FCM payload (and tap target) is well-formed.
	if f.ImageURL != nil && !strings.HasPrefix(*f.ImageURL, "https://") {
		writeErr(w, http.StatusBadRequest, "invalid_request", "image_url must be an https URL")
		return f, meta, false
	}

	ids := make([]uuid.UUID, 0, len(body.TargetUserIDs))
	for _, s := range body.TargetUserIDs {
		id, err := uuid.Parse(strings.TrimSpace(s))
		if err != nil {
			writeErr(w, http.StatusBadRequest, "invalid_request", "target_user_ids contains an invalid id")
			return f, meta, false
		}
		ids = append(ids, id)
	}
	f.TargetUserIDs = ids
	if f.Segment == "users" && len(ids) == 0 {
		writeErr(w, http.StatusBadRequest, "invalid_request", "select at least one user for the 'users' segment")
		return f, meta, false
	}

	meta.Action = strings.TrimSpace(body.Action)
	if meta.Action == "" {
		meta.Action = "draft"
	}
	meta.ScheduledAt = strings.TrimSpace(body.ScheduledAt)
	return f, meta, true
}

// dispatchAsync runs an immediate send off the request path so a large fan-out
// never blocks the HTTP response.
func (d *Deps) dispatchAsync(id uuid.UUID) {
	if d.Notify == nil {
		return
	}
	go func() {
		_ = d.Notify.DispatchCampaign(context.Background(), id)
	}()
}

func (d *Deps) handleListCampaigns(w http.ResponseWriter, r *http.Request) {
	limit := queryInt(r, "limit", 50)
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	offset := queryInt(r, "offset", 0)
	if offset < 0 {
		offset = 0
	}
	var status *string
	if s := strings.TrimSpace(r.URL.Query().Get("status")); s != "" {
		status = &s
	}
	var q *string
	if s := strings.TrimSpace(r.URL.Query().Get("q")); s != "" {
		q = &s
	}

	rows, err := d.St.Q.ListCampaigns(r.Context(), db.ListCampaignsParams{
		Status: status, Q: q, Lim: limit, Off: offset,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not list campaigns")
		return
	}
	out := make([]map[string]any, 0, len(rows))
	for _, c := range rows {
		out = append(out, campaignJSON(c))
	}
	writeJSON(w, http.StatusOK, map[string]any{"campaigns": out})
}

func (d *Deps) handleGetCampaign(w http.ResponseWriter, r *http.Request) {
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	c, err := d.St.Q.GetCampaign(r.Context(), id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "campaign not found")
		return
	}
	writeJSON(w, http.StatusOK, campaignJSON(c))
}

func (d *Deps) handleCreateCampaign(w http.ResponseWriter, r *http.Request) {
	f, meta, ok := decodeCampaignBody(w, r)
	if !ok {
		return
	}

	status := "draft"
	var scheduledAt *time.Time
	switch meta.Action {
	case "draft":
		// nothing extra
	case "send_now":
		status = "draft" // dispatcher owns the draft→sending→sent transition
	case "schedule":
		t, err := time.Parse(time.RFC3339, meta.ScheduledAt)
		if err != nil {
			writeErr(w, http.StatusBadRequest, "invalid_request", "scheduled_at must be an RFC3339 timestamp")
			return
		}
		if t.Before(time.Now()) {
			writeErr(w, http.StatusBadRequest, "invalid_request", "scheduled_at must be in the future")
			return
		}
		status = "scheduled"
		scheduledAt = &t
	default:
		writeErr(w, http.StatusBadRequest, "invalid_request", "action must be draft, send_now or schedule")
		return
	}

	c, err := d.St.Q.CreateCampaign(r.Context(), db.CreateCampaignParams{
		Title:         f.Title,
		Body:          f.Body,
		ImageUrl:      f.ImageURL,
		Link:          f.Link,
		Kind:          f.Kind,
		Segment:       f.Segment,
		TargetUserIds: f.TargetUserIDs,
		Status:        status,
		ScheduledAt:   scheduledAt,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not create campaign")
		return
	}

	switch meta.Action {
	case "send_now":
		d.dispatchAsync(c.ID)
	case "schedule":
		if !d.enqueueScheduled(c.ID, *scheduledAt) {
			// Couldn't schedule — surface it but keep the row (operator can retry send).
			writeErr(w, http.StatusInternalServerError, "schedule_failed", "campaign saved but could not be scheduled")
			return
		}
	}

	writeJSON(w, http.StatusCreated, campaignJSON(c))
}

// enqueueScheduled registers the asynq delayed task; returns false on failure.
func (d *Deps) enqueueScheduled(id uuid.UUID, at time.Time) bool {
	if d.Tasks == nil {
		return false
	}
	task, err := notify.NewCampaignSendTask(id)
	if err != nil {
		return false
	}
	if _, err := d.Tasks.Enqueue(task, asynq.ProcessAt(at)); err != nil {
		d.Log.Error("campaign: enqueue failed", "err", err, "campaign", id)
		return false
	}
	return true
}

func (d *Deps) handleUpdateCampaign(w http.ResponseWriter, r *http.Request) {
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	existing, err := d.St.Q.GetCampaign(r.Context(), id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "campaign not found")
		return
	}
	if existing.Status != "draft" {
		writeErr(w, http.StatusConflict, "not_editable", "only draft campaigns can be edited")
		return
	}

	f, _, ok := decodeCampaignBody(w, r)
	if !ok {
		return
	}
	c, err := d.St.Q.UpdateCampaign(r.Context(), db.UpdateCampaignParams{
		ID:            id,
		Title:         f.Title,
		Body:          f.Body,
		ImageUrl:      f.ImageURL,
		Link:          f.Link,
		Kind:          f.Kind,
		Segment:       f.Segment,
		TargetUserIds: f.TargetUserIDs,
		Status:        "draft",
		ScheduledAt:   nil,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not update campaign")
		return
	}
	writeJSON(w, http.StatusOK, campaignJSON(c))
}

func (d *Deps) handleDeleteCampaign(w http.ResponseWriter, r *http.Request) {
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	existing, err := d.St.Q.GetCampaign(r.Context(), id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "campaign not found")
		return
	}
	if existing.Status == "scheduled" {
		// Cancel rather than delete: the asynq job re-checks status and no-ops.
		if err := d.St.Q.UpdateCampaignStatus(r.Context(), db.UpdateCampaignStatusParams{ID: id, Status: "canceled"}); err != nil {
			writeErr(w, http.StatusInternalServerError, "db_error", "could not cancel campaign")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"status": "canceled"})
		return
	}
	if existing.Status == "sending" {
		writeErr(w, http.StatusConflict, "in_progress", "campaign is currently sending")
		return
	}
	if err := d.St.Q.DeleteCampaign(r.Context(), id); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not delete campaign")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (d *Deps) handleSendCampaign(w http.ResponseWriter, r *http.Request) {
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	c, err := d.St.Q.GetCampaign(r.Context(), id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "campaign not found")
		return
	}
	if c.Status != "draft" && c.Status != "scheduled" {
		writeErr(w, http.StatusConflict, "not_sendable", "only draft or scheduled campaigns can be sent now")
		return
	}
	d.dispatchAsync(id)
	writeJSON(w, http.StatusAccepted, map[string]any{"status": "sending"})
}

func (d *Deps) handleResendCampaign(w http.ResponseWriter, r *http.Request) {
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	src, err := d.St.Q.GetCampaign(r.Context(), id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "campaign not found")
		return
	}
	// Clone into a fresh campaign (history is per-send) and dispatch immediately.
	c, err := d.St.Q.CreateCampaign(r.Context(), db.CreateCampaignParams{
		Title:         src.Title,
		Body:          src.Body,
		ImageUrl:      src.ImageUrl,
		Link:          src.Link,
		Kind:          src.Kind,
		Segment:       src.Segment,
		TargetUserIds: src.TargetUserIds,
		Status:        "draft",
		ScheduledAt:   nil,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not clone campaign")
		return
	}
	d.dispatchAsync(c.ID)
	writeJSON(w, http.StatusCreated, campaignJSON(c))
}

// handleAudiencePreview returns recipient counts for a prospective send so the
// composer can show "this reaches N devices / M users" before committing.
func (d *Deps) handleAudiencePreview(w http.ResponseWriter, r *http.Request) {
	segment := strings.TrimSpace(r.URL.Query().Get("segment"))
	if segment == "" {
		segment = "all"
	}
	if !validSegments[segment] {
		writeErr(w, http.StatusBadRequest, "invalid_request", "unknown segment")
		return
	}
	ctx := r.Context()
	var devices, users int64
	switch segment {
	case "plan:free":
		devices, _ = d.St.Q.CountDeviceTokensByPlan(ctx, "free")
		users, _ = d.St.Q.CountActiveUsersByPlan(ctx, "free")
	case "plan:premium":
		devices, _ = d.St.Q.CountDeviceTokensByPlan(ctx, "premium")
		users, _ = d.St.Q.CountActiveUsersByPlan(ctx, "premium")
	case "users":
		ids := parseUUIDList(r.URL.Query().Get("user_ids"))
		users = int64(len(ids))
		if len(ids) > 0 {
			devices, _ = d.St.Q.CountDeviceTokensForUsers(ctx, ids)
		}
	default: // all
		devices, _ = d.St.Q.CountAllDeviceTokens(ctx)
		users, _ = d.St.Q.CountActiveUsers(ctx)
	}
	writeJSON(w, http.StatusOK, map[string]any{"devices": devices, "users": users})
}

func parseUUIDList(s string) []uuid.UUID {
	out := []uuid.UUID{}
	for _, part := range strings.Split(s, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		if id, err := uuid.Parse(part); err == nil {
			out = append(out, id)
		}
	}
	return out
}

// handleAdminSearchUsers powers the "selected users" picker.
func (d *Deps) handleAdminSearchUsers(w http.ResponseWriter, r *http.Request) {
	limit := queryInt(r, "limit", 20)
	if limit <= 0 || limit > 50 {
		limit = 20
	}
	var q *string
	if s := strings.TrimSpace(r.URL.Query().Get("q")); s != "" {
		q = &s
	}
	rows, err := d.St.Q.SearchUsers(r.Context(), db.SearchUsersParams{Q: q, Lim: limit})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not search users")
		return
	}
	out := make([]map[string]any, 0, len(rows))
	for _, u := range rows {
		out = append(out, map[string]any{
			"id":           u.ID,
			"display_name": u.DisplayName,
			"email":        u.Email,
			"phone":        u.Phone,
			"username":     u.Username,
			"plan":         u.Plan,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"users": out})
}
