package httpapi

import (
	"net/http"
	"time"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// ── User-facing opt-out ─────────────────────────────────────────────────────
//
// Marketing/re-engagement push has to be switchable off from inside the app
// (Apple review guideline 4.5.4, and Play's user-data policy expects the same),
// so the Settings toggle reads and writes here. A user with no row yet is
// treated as opted in, matching the enrol-on-device-registration default.

func (d *Deps) handleGetNotificationPrefs(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	enabled := true
	var next *time.Time
	if st, err := d.St.Q.GetRetentionState(r.Context(), uid); err == nil {
		enabled = st.Enabled
		next = &st.NextPushAt
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"channel_updates": enabled,
		"next_push_at":    next,
	})
}

func (d *Deps) handleUpdateNotificationPrefs(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	var body struct {
		ChannelUpdates *bool `json:"channel_updates"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if body.ChannelUpdates == nil {
		writeErr(w, http.StatusBadRequest, "invalid_input", "channel_updates is required")
		return
	}
	st, err := d.St.Q.SetRetentionEnabled(r.Context(), db.SetRetentionEnabledParams{
		UserID:  uid,
		Enabled: *body.ChannelUpdates,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not save notification settings")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"channel_updates": st.Enabled,
		"next_push_at":    st.NextPushAt,
	})
}

// ── Admin controls ──────────────────────────────────────────────────────────

func retentionConfigJSON(c db.AppConfig, s db.RetentionStatsRow) map[string]any {
	return map[string]any{
		"enabled":     c.RetentionPushEnabled,
		"min_minutes": c.RetentionMinMinutes,
		"max_minutes": c.RetentionMaxMinutes,
		"daily_cap":   c.RetentionDailyCap,
		"quiet_start": c.RetentionQuietStart,
		"quiet_end":   c.RetentionQuietEnd,
		"timezone":    c.RetentionTimezone,
		"stats": map[string]any{
			"enrolled":   s.Enrolled,
			"opted_out":  s.OptedOut,
			"reachable":  s.Reachable, // enrolled, opted in, and has a live device token
			"due_now":    s.DueNow,
			"pushed_24h": s.Pushed24h,
		},
	}
}

func (d *Deps) handleGetRetentionConfig(w http.ResponseWriter, r *http.Request) {
	cfg := d.effectiveAppConfig(r.Context())
	stats, err := d.St.Q.RetentionStats(r.Context())
	if err != nil {
		d.Log.Warn("retention: stats failed", "err", err)
	}
	writeJSON(w, http.StatusOK, retentionConfigJSON(cfg, stats))
}

// handleUpdateRetentionConfig changes the live cadence / kill switch. Takes
// effect on the worker's next sweep (within tickInterval), no redeploy needed.
func (d *Deps) handleUpdateRetentionConfig(w http.ResponseWriter, r *http.Request) {
	cur := d.effectiveAppConfig(r.Context())
	var body struct {
		Enabled    *bool   `json:"enabled"`
		MinMinutes *int32  `json:"min_minutes"`
		MaxMinutes *int32  `json:"max_minutes"`
		DailyCap   *int32  `json:"daily_cap"`
		QuietStart *int32  `json:"quiet_start"`
		QuietEnd   *int32  `json:"quiet_end"`
		Timezone   *string `json:"timezone"`
	}
	if !readJSON(w, r, &body) {
		return
	}

	p := db.UpdateRetentionConfigParams{
		Enabled:    cur.RetentionPushEnabled,
		MinMinutes: cur.RetentionMinMinutes,
		MaxMinutes: cur.RetentionMaxMinutes,
		DailyCap:   cur.RetentionDailyCap,
		QuietStart: cur.RetentionQuietStart,
		QuietEnd:   cur.RetentionQuietEnd,
		Timezone:   cur.RetentionTimezone,
	}
	if body.Enabled != nil {
		p.Enabled = *body.Enabled
	}
	if body.MinMinutes != nil {
		p.MinMinutes = *body.MinMinutes
	}
	if body.MaxMinutes != nil {
		p.MaxMinutes = *body.MaxMinutes
	}
	if body.DailyCap != nil {
		p.DailyCap = *body.DailyCap
	}
	if body.QuietStart != nil {
		p.QuietStart = *body.QuietStart
	}
	if body.QuietEnd != nil {
		p.QuietEnd = *body.QuietEnd
	}
	if body.Timezone != nil {
		p.Timezone = *body.Timezone
	}

	// Validate here rather than relying on the scheduler's defensive clamp, so a
	// bad value is reported to the operator instead of silently corrected.
	if p.MinMinutes < 1 {
		writeErr(w, http.StatusBadRequest, "invalid_input", "min_minutes must be at least 1")
		return
	}
	if p.MaxMinutes < p.MinMinutes {
		writeErr(w, http.StatusBadRequest, "invalid_input", "max_minutes must be >= min_minutes")
		return
	}
	if p.DailyCap < 1 {
		writeErr(w, http.StatusBadRequest, "invalid_input", "daily_cap must be at least 1")
		return
	}
	if p.QuietStart < 0 || p.QuietStart > 23 || p.QuietEnd < 0 || p.QuietEnd > 23 {
		writeErr(w, http.StatusBadRequest, "invalid_input", "quiet hours must be 0-23")
		return
	}
	if _, err := time.LoadLocation(p.Timezone); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_input", "unknown timezone")
		return
	}

	cfg, err := d.St.Q.UpdateRetentionConfig(r.Context(), p)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not save retention config")
		return
	}
	stats, _ := d.St.Q.RetentionStats(r.Context())
	writeJSON(w, http.StatusOK, retentionConfigJSON(cfg, stats))
}
