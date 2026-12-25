package httpapi

import (
	"crypto/subtle"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/netsphereofficial-jpg/bytebox-api/internal/ingest"
)

// botAuth gates the /bot surface with the shared X-Bot-Token secret (distinct
// from the admin X-Internal-Token). Constant-time compare avoids timing leaks.
func (d *Deps) botAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got := r.Header.Get("X-Bot-Token")
		if d.BotToken == "" || subtle.ConstantTimeCompare([]byte(got), []byte(d.BotToken)) != 1 {
			writeErr(w, http.StatusUnauthorized, "unauthorized", "invalid bot token")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (d *Deps) watchURL(token string) string {
	return strings.TrimRight(d.PublicWebURL, "/") + "/s/" + token
}

// handleIngestTerabox accepts a TeraBox share link from the bot, creates (or
// reuses) an ingest job, and enqueues the worker. Idempotent per share link:
// a repeat of an already-converted link returns the cached watch URL instantly.
func (d *Deps) handleIngestTerabox(w http.ResponseWriter, r *http.Request) {
	var body struct {
		URL    string `json:"url"`
		FsID   string `json:"fs_id"`
		ChatID int64  `json:"tg_chat_id"`
		MsgID  int64  `json:"tg_msg_id"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	body.URL = strings.TrimSpace(body.URL)
	if body.URL == "" || !ingest.HostAllowed(body.URL) {
		writeErr(w, http.StatusBadRequest, "bad_host", "not a recognized TeraBox share link")
		return
	}
	surl, err := ingest.ExtractSurl(body.URL)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "bad_link", "could not read the share token")
		return
	}

	var fsID *string
	if body.FsID != "" {
		fsID = &body.FsID
	}
	var chatID, msgID *int64
	if body.ChatID != 0 {
		chatID = &body.ChatID
	}
	if body.MsgID != 0 {
		msgID = &body.MsgID
	}

	job, created, err := d.TeraboxJobs.CreateOrGet(r.Context(), surl, fsID, body.URL, chatID, msgID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not create ingest job")
		return
	}

	// Cache hit: already converted — hand back the link, no work.
	if job.Status == "ready" && job.ShareToken != nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"job_id": job.ID, "status": "ready", "share_url": d.watchURL(*job.ShareToken),
		})
		return
	}

	// New job, a retry of a failed one, or one orphaned mid-flight by a worker
	// that died: (re)enqueue. Without the stale case a row stuck in 'downloading'
	// could never be revived — re-pasting the link returned "queued" while
	// enqueueing nothing, so the user waited on work that would never run.
	if created || job.Status == "failed" || job.Stale() {
		if !created {
			_ = d.TeraboxJobs.SetStatus(r.Context(), job.ID, "queued")
		}
		if task, terr := ingest.NewIngestTask(job.ID); terr == nil {
			if _, eerr := d.Tasks.Enqueue(task); eerr != nil {
				d.Log.Warn("enqueue terabox ingest failed", "err", eerr, "job", job.ID)
			}
		}
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"job_id": job.ID, "status": "queued"})
}

// handleIngestJobStatus lets the bot poll a job when it isn't using the
// worker's Telegram callback.
func (d *Deps) handleIngestJobStatus(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "bad job id")
		return
	}
	job, err := d.TeraboxJobs.Get(r.Context(), id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "job not found")
		return
	}
	out := map[string]any{"job_id": job.ID, "status": job.Status}
	if job.ShareToken != nil {
		out["share_url"] = d.watchURL(*job.ShareToken)
	}
	if job.ErrorCode != nil {
		out["error_code"] = *job.ErrorCode
	}
	writeJSON(w, http.StatusOK, out)
}
