package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// First-party analytics tracking. Everything here writes to our own Postgres —
// no third-party SDK, honoring the app's "no trackers, ever" consent promise.
// Writes are best-effort and off the request's critical path: a tracking failure
// never affects the user-facing response.

// emitEvent appends one row to the lean event log. Fire-and-forget: it runs in a
// goroutine with its own context so a slow insert can't add latency to (or be
// cancelled by) the originating request — downloads in particular stream for a
// long time and we record the event up front.
func (d *Deps) emitEvent(uid *uuid.UUID, name, source string, props map[string]any) {
	raw := []byte("{}")
	if props != nil {
		if b, err := json.Marshal(props); err == nil {
			raw = b
		}
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := d.St.Q.InsertEvent(ctx, db.InsertEventParams{Name: name, Source: source, Props: raw, UserID: uid}); err != nil {
			d.Log.Debug("analytics: insert event failed", "name", name, "err", err)
		}
	}()
}

// activitySeen throttles the per-request activity write to at most once per user
// per window, so DAU/retention stay accurate to the day without a DB write on
// every API call. In-memory is fine: a process restart just re-bumps on the next
// request (the day row is idempotent via ON CONFLICT DO NOTHING).
var activitySeen sync.Map // uuid.UUID -> time.Time

const activityThrottle = 10 * time.Minute

// trackActivity bumps last_active_at + records the user's UTC active-day. Mounted
// inside the authenticated group, after Authed has stashed the claims.
func (d *Deps) trackActivity(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next.ServeHTTP(w, r)
		uid, ok := userID(r)
		if !ok {
			return
		}
		now := time.Now()
		if last, seen := activitySeen.Load(uid); seen {
			if t, _ := last.(time.Time); now.Sub(t) < activityThrottle {
				return
			}
		}
		activitySeen.Store(uid, now)
		day := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			_ = d.St.Q.TouchUserActive(ctx, uid)
			_ = d.St.Q.UpsertUserActivity(ctx, db.UpsertUserActivityParams{UserID: uid, Day: day})
		}()
	})
}

// trackDownload records one download/stream of a file. Egress is recorded nowhere
// else, so this is the source for download analytics + bandwidth-cost attribution.
// We count one event per playback/download START, not per HTTP range chunk: a
// fresh open sends no Range header or "bytes=0-"; a seek sends some other offset.
func (d *Deps) trackDownload(r *http.Request, uid uuid.UUID, f db.File, via string) {
	if rng := r.Header.Get("Range"); rng != "" && !strings.HasPrefix(rng, "bytes=0-") {
		return
	}
	u := uid
	d.emitEvent(&u, "file.downloaded", "server", map[string]any{
		"file_id": f.ID.String(),
		"kind":    f.Kind,
		"bytes":   f.SizeBytes,
		"name":    f.Name,
		"via":     via,
	})
}

// allowedClientEvents is the whitelist of names the client may emit. Keeping it
// closed stops the event log from filling with arbitrary names and bounds what
// the app can record — the opposite of a vanity firehose.
var allowedClientEvents = map[string]bool{
	"onboarding.viewed":     true, // {page, skipped} — onboarding drop-off
	"screen.opened":         true, // {screen} — discovery of read-only feature surfaces
	"pricing.viewed":        true, // {source} — upgrade-intent funnel: top
	"pricing.plan_selected": true, // {cycle}
	"pricing.start_tapped":  true, // upgrade-intent funnel: intent
	"pricing.dismissed":     true, // {furthest_stage} — left the paywall without paying
	"upload.started":        true, // {source} — upload method mix (photos/media/files/folder)
	"referral.shared":       true, // growth loop: invite shared
	"referral.code_copied":  true, // growth loop: code copied
	"share.created":         true, // {type} — public/password/expiring
	"ad.shown":              true, // {placement, format} — an ad was displayed
	"ad.clicked":            true, // {placement, format} — an ad was tapped
	"ad.rewarded":           true, // {placement, format, amount} — rewarded ad completed
	"ad.failed":             true, // {placement, format, code} — ad failed to load/show
}

// handleIngestEvents accepts a small batch of first-party client events. Authed,
// whitelisted, and capped so it can't be abused. Server time is authoritative;
// any client timestamp is ignored.
func (d *Deps) handleIngestEvents(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	var body struct {
		Events []struct {
			Name  string         `json:"name"`
			Props map[string]any `json:"props"`
		} `json:"events"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if len(body.Events) > 100 {
		body.Events = body.Events[:100]
	}
	for _, e := range body.Events {
		name := strings.TrimSpace(e.Name)
		if name == "" || !allowedClientEvents[name] {
			continue
		}
		u := uid
		d.emitEvent(&u, name, "client", e.Props)
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"ok": true})
}
