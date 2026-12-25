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

	// ── Ads: the money events ────────────────────────────────────────────────
	// AdMob reports revenue per AD UNIT, and all four units are shared across
	// every placement, so per-placement value is unmeasurable at AdMob's end.
	// OnPaidEvent is the only way to attribute revenue to a placement.
	"ad.revenue":   true, // {placement, format, micros, currency, precision}
	"ad.requested": true, // {placement, format} — denominator for fill rate
	"ad.loaded":    true, // {placement, format, ms} — fill + latency

	// ── Notifications: the whole rail was unmeasurable ───────────────────────
	// Nothing recorded a tray open, so push CTR could only ever be inferred
	// from an activity-timestamp join. These make it a direct measurement.
	"push.opened":     true, // {link, rail, cold} — tray notification tapped
	"push.received":   true, // {rail} — arrived while the app was foregrounded
	"push.permission": true, // {granted} — the POST_NOTIFICATIONS outcome
	// {action, trigger, mode, attempt} — the permission ASK funnel, one step
	// above push.permission: which trigger (app start / channel followed /
	// periodic) got the sheet shown, and which converted. Android grants exactly
	// one system dialog per install, so knowing where to spend it is the whole
	// game — reach is 24% of active users and caps every re-engagement rail.
	// mode = sheet (dialog still available) | settings (dialog spent, nudging
	// toward the OS page). NOTE the older 'push.priming' name was never on this
	// list, so that funnel was silently dropped for its entire life.
	"push.ask": true,

	// {status, code} — the UMP consent gate that now runs before the first ad
	// request. status = shown | not_required | form_error | update_error | threw.
	// The GDPR/US-state messages were published in the AdMob console but the app
	// never called UMP, so EEA users were served personalised ads with no consent
	// collected. Anything but shown/not_required in the EEA is a serving risk.
	"ads.consent": true,

	// {watches} — the Play in-app review sheet was requested after this many
	// watched videos. Google's API reports NOTHING back (not whether the sheet
	// appeared, not whether the user rated, not the score), so this ask-side
	// count is the only signal there is; read it against the store's own
	// ratings-per-day, never as a conversion.
	"rating.prompt": true,

	// ── Deep links: grammar drift was invisible in production ────────────────
	"deeplink.opened":    true, // {head, source} — source = push | os | referrer | inbox
	"deeplink.unhandled": true, // {head, source} — a link nothing claimed

	// ── Activation: the two levers that actually predict retention ───────────
	// Users in 2 channels return at 64.6% vs 15.5% in 1; users who upload
	// return at 45.5% vs 16.7%. These make the funnel to each one visible.
	"activation.channel_joined": true, // {source, total} — total = channels after joining
	"activation.first_upload":   true, // {source}
	"activation.checklist":      true, // {step, action} — action = shown | tapped | done | dismissed
	"signup.completed":          true, // {method} — password | phone | google
	"session.start":             true, // {cold} — app open, for session counting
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
