package httpapi

import (
	"net/http"
	"strconv"

	"github.com/google/uuid"

	"github.com/netsphereofficial-jpg/bytebox-api/internal/video"
)

// handleAdminRetranscodeMissing re-runs the transcode job for videos that ended
// up with no poster, so their chat/channel thumbnail stops being a blank tile.
//
// Those files are fallout from the old all-or-nothing pipeline: the poster was
// generated fine, but a failure in the far more expensive full-length stream
// re-encode (a multi-hour source would blow the task deadline and get SIGKILLed)
// discarded every asset including the poster. The pipeline now records each
// asset independently, so simply re-queueing these files fixes them.
//
// Admin-only (X-Internal-Token). Idempotent — re-running it just re-queues
// whatever is still missing — and bounded by ?limit= (default 50, max 500) so a
// large backfill can be done in controlled batches rather than swamping the
// single CPU-bound worker.
func (d *Deps) handleAdminRetranscodeMissing(w http.ResponseWriter, r *http.Request) {
	if d.Tasks == nil {
		writeErr(w, http.StatusServiceUnavailable, "tasks_disabled", "the task queue is not configured")
		return
	}
	limit := 50
	if v := r.URL.Query().Get("limit"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 && n <= 500 {
			limit = n
		}
	}
	rows, err := d.Pool.Query(r.Context(),
		`SELECT id FROM files
		  WHERE kind = 'video' AND poster_key IS NULL AND deleted_at IS NULL
		  ORDER BY created_at DESC
		  LIMIT $1`, limit)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not list videos")
		return
	}
	defer rows.Close()

	var ids []uuid.UUID
	for rows.Next() {
		var id uuid.UUID
		if err := rows.Scan(&id); err == nil {
			ids = append(ids, id)
		}
	}
	if rows.Err() != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not read videos")
		return
	}

	queued := 0
	for _, id := range ids {
		task, terr := video.NewTranscodeTask(id)
		if terr != nil {
			continue
		}
		if _, e := d.Tasks.Enqueue(task); e == nil {
			queued++
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"found": len(ids), "queued": queued})
}
