package httpapi

import (
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/netsphereofficial-jpg/bytebox-api/internal/notify"
	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

func scheduledPostJSON(sp db.ScheduledPost) map[string]any {
	return map[string]any{
		"id":           sp.ID,
		"body":         sp.Body,
		"file_id":      sp.FileID,
		"scheduled_at": sp.ScheduledAt,
		"status":       sp.Status,
	}
}

// handleSchedulePost queues a post to publish to a channel at a future time.
func (d *Deps) handleSchedulePost(w http.ResponseWriter, r *http.Request) {
	cid, uid, ok := d.channelAdminOr403(w, r)
	if !ok {
		return
	}
	var body struct {
		Body        string `json:"body"`
		FileID      string `json:"file_id"`
		ScheduledAt string `json:"scheduled_at"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	at, err := time.Parse(time.RFC3339, strings.TrimSpace(body.ScheduledAt))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_input", "scheduled_at must be RFC3339")
		return
	}
	if at.Before(time.Now().Add(10 * time.Second)) {
		writeErr(w, http.StatusBadRequest, "invalid_input", "scheduled_at must be in the future")
		return
	}
	text := strings.TrimSpace(body.Body)
	var fileID *uuid.UUID
	if body.FileID != "" {
		if fid, e := uuid.Parse(body.FileID); e == nil {
			if _, ge := d.St.Q.GetFile(r.Context(), db.GetFileParams{ID: fid, OwnerID: uid}); ge == nil {
				fileID = &fid
			}
		}
	}
	if text == "" && fileID == nil {
		writeErr(w, http.StatusBadRequest, "invalid_input", "a body or file is required")
		return
	}
	sp, err := d.St.Q.CreateScheduledPost(r.Context(), db.CreateScheduledPostParams{
		ChannelID: cid, AuthorID: &uid, Body: text, FileID: fileID, ScheduledAt: at,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not schedule post")
		return
	}
	if task, e := notify.NewPublishPostTask(sp.ID, at); e == nil && d.Tasks != nil {
		if _, ee := d.Tasks.Enqueue(task); ee != nil {
			d.Log.Warn("schedule: enqueue failed", "err", ee)
		}
	}
	writeJSON(w, http.StatusCreated, scheduledPostJSON(sp))
}

func (d *Deps) handleListScheduledPosts(w http.ResponseWriter, r *http.Request) {
	cid, _, ok := d.channelAdminOr403(w, r)
	if !ok {
		return
	}
	rows, err := d.St.Q.ListScheduledPosts(r.Context(), cid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load scheduled posts")
		return
	}
	out := make([]map[string]any, 0, len(rows))
	for _, sp := range rows {
		out = append(out, scheduledPostJSON(sp))
	}
	writeJSON(w, http.StatusOK, map[string]any{"scheduled": out})
}

func (d *Deps) handleCancelScheduledPost(w http.ResponseWriter, r *http.Request) {
	cid, _, ok := d.channelAdminOr403(w, r)
	if !ok {
		return
	}
	sid, err := uuid.Parse(chi.URLParam(r, "schedId"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "invalid id")
		return
	}
	sp, err := d.St.Q.GetScheduledPost(r.Context(), sid)
	if err != nil || sp.ChannelID != cid {
		writeErr(w, http.StatusNotFound, "not_found", "scheduled post not found")
		return
	}
	if err := d.St.Q.SetScheduledPostStatus(r.Context(), db.SetScheduledPostStatusParams{ID: sid, Status: "canceled"}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not cancel")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
