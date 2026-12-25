package httpapi

import (
	"net/http"
)

// handleMyStorage answers "what is using my space" in one query instead of
// making the client download its entire file list and add it up.
//
// The web app was doing exactly that: GET /v1/files/recent?limit=20000, then
// grouping client-side. Correct, but it costs one row per file to render a
// breakdown, and it cannot see the recycle bin at all.
//
// used_bytes remains the authoritative number and is echoed here so a client
// needs one call, not two. The per-kind totals will normally sum to LESS than
// used_bytes, because trashed files still occupy quota until they are purged;
// trashed is returned alongside so the difference is explainable rather than
// mysterious.
func (d *Deps) handleMyStorage(w http.ResponseWriter, r *http.Request) {
	uid, ok := userID(r)
	if !ok {
		writeErr(w, http.StatusUnauthorized, "unauthorized", "no session")
		return
	}

	u, err := d.St.Q.GetUserByID(r.Context(), uid)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "account not found")
		return
	}

	rows, err := d.St.Q.StorageByKind(r.Context(), uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not total your storage")
		return
	}

	byKind := make([]map[string]any, 0, len(rows))
	var liveBytes, liveFiles int64
	for _, row := range rows {
		byKind = append(byKind, map[string]any{
			"kind":  row.Kind,
			"bytes": row.Bytes,
			"files": row.Files,
		})
		liveBytes += row.Bytes
		liveFiles += row.Files
	}

	resp := map[string]any{
		// Authoritative account figures, straight from the users row.
		"used_bytes":  u.UsedBytes,
		"quota_bytes": u.QuotaBytes,
		// Live files only: what the file manager actually shows.
		"total_bytes": liveBytes,
		"total_files": liveFiles,
		"by_kind":     byKind,
	}

	// Best-effort extras: a failure here should not cost the caller the whole
	// breakdown, so each one is simply omitted if it cannot be read.
	if t, terr := d.St.Q.StorageTrashed(r.Context(), uid); terr == nil {
		resp["trashed_bytes"] = t.Bytes
		resp["trashed_files"] = t.Files
	}
	if n, berr := d.St.Q.SumBackupBytes(r.Context(), uid); berr == nil {
		resp["backup_bytes"] = n
	}

	writeJSON(w, http.StatusOK, resp)
}
