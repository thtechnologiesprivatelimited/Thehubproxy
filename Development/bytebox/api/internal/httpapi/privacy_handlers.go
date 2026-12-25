package httpapi

import (
	"context"
	"net/http"
	"strings"

	"github.com/google/uuid"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// loadPrivacy returns a user's privacy settings, or all-permissive defaults when
// no row exists (so existing users behave exactly as before).
func (d *Deps) loadPrivacy(ctx context.Context, uid uuid.UUID) db.UserPrivacy {
	p, err := d.St.Q.GetPrivacy(ctx, uid)
	if err != nil {
		return db.UserPrivacy{
			UserID: uid, LastSeen: "everyone", OnlineStatus: "everyone",
			ProfilePhoto: "everyone", ReadReceipts: true, PhoneDiscoverable: true,
			Discoverable: true, PhoneVisibility: "contacts", PhoneFindable: "everyone",
		}
	}
	return p
}

// visibleTo reports whether [viewer] may see a field of [target] governed by an
// everyone / contacts / contacts_except / nobody setting.
func (d *Deps) visibleTo(ctx context.Context, target, viewer uuid.UUID, setting string) bool {
	if target == viewer {
		return true
	}
	switch setting {
	case "nobody":
		return false
	case "contacts":
		ok, _ := d.St.Q.IsContact(ctx, db.IsContactParams{UserID: target, PeerID: viewer})
		return ok
	case "contacts_except":
		ok, _ := d.St.Q.IsContact(ctx, db.IsContactParams{UserID: target, PeerID: viewer})
		if !ok {
			return false
		}
		excluded, _ := d.St.Q.IsLastSeenExcluded(ctx, db.IsLastSeenExcludedParams{UserID: target, ExcludedID: viewer})
		return !excluded
	default: // "everyone"
		return true
	}
}

// onlineForViewer resolves, for a batch of peers, whether each is online AND the
// viewer is permitted to see it under that peer's online-status privacy. Fully
// batched — a fixed number of queries regardless of peer count — so callers like
// the conversation list stay O(1) in round-trips (no per-peer N+1).
func (d *Deps) onlineForViewer(ctx context.Context, viewer uuid.UUID, peerIDs []uuid.UUID) map[uuid.UUID]bool {
	out := make(map[uuid.UUID]bool, len(peerIDs))
	if len(peerIDs) == 0 {
		return out
	}
	live := d.RT.Online(ctx, peerIDs)

	setting := make(map[uuid.UUID]string, len(peerIDs))
	if rows, err := d.St.Q.ListOnlineStatusFor(ctx, peerIDs); err == nil {
		for _, r := range rows {
			setting[r.UserID] = r.OnlineStatus
		}
	}
	isContact := make(map[uuid.UUID]bool)
	if rows, err := d.St.Q.ContactsWhoAdded(ctx, db.ContactsWhoAddedParams{Viewer: viewer, Ids: peerIDs}); err == nil {
		for _, id := range rows {
			isContact[id] = true
		}
	}
	excludedBy := make(map[uuid.UUID]bool)
	if rows, err := d.St.Q.ExcludedByAmong(ctx, db.ExcludedByAmongParams{Viewer: viewer, Ids: peerIDs}); err == nil {
		for _, id := range rows {
			excludedBy[id] = true
		}
	}

	for _, id := range peerIDs {
		if !live[id] {
			continue // offline → false (map zero-value); nothing to reveal
		}
		vis := true
		switch setting[id] { // absent row ⇒ "" ⇒ everyone
		case "nobody":
			vis = false
		case "contacts":
			vis = isContact[id]
		case "contacts_except":
			vis = isContact[id] && !excludedBy[id]
		}
		out[id] = vis
	}
	return out
}

func privacyJSON(p db.UserPrivacy, except []uuid.UUID) map[string]any {
	ex := make([]string, len(except))
	for i, id := range except {
		ex[i] = id.String()
	}
	return map[string]any{
		"last_seen":          p.LastSeen,
		"online_status":      p.OnlineStatus,
		"profile_photo":      p.ProfilePhoto,
		"read_receipts":      p.ReadReceipts,
		"phone_discoverable": p.PhoneDiscoverable,
		"discoverable":       p.Discoverable,
		"phone_visibility":   p.PhoneVisibility, // who can see my number
		"phone_findable":     p.PhoneFindable,   // who can find me by number
		// User IDs excluded from last-seen/online under the "my contacts except…" mode.
		"last_seen_except": ex,
	}
}

func (d *Deps) handleGetPrivacy(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	except, _ := d.St.Q.ListLastSeenExceptions(r.Context(), uid)
	writeJSON(w, http.StatusOK, privacyJSON(d.loadPrivacy(r.Context(), uid), except))
}

func (d *Deps) handleUpdatePrivacy(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	cur := d.loadPrivacy(r.Context(), uid)
	var body struct {
		LastSeen          *string   `json:"last_seen"`
		OnlineStatus      *string   `json:"online_status"`
		ProfilePhoto      *string   `json:"profile_photo"`
		ReadReceipts      *bool     `json:"read_receipts"`
		PhoneDiscoverable *bool     `json:"phone_discoverable"`
		Discoverable      *bool     `json:"discoverable"`
		PhoneVisibility   *string   `json:"phone_visibility"`
		PhoneFindable     *string   `json:"phone_findable"`
		LastSeenExcept    *[]string `json:"last_seen_except"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	// profile_photo has no "except" list, so it stays everyone/contacts/nobody.
	vis := func(v *string, fallback string, allowExcept bool) (string, bool) {
		if v == nil {
			return fallback, true
		}
		switch *v {
		case "everyone", "contacts", "nobody":
			return *v, true
		case "contacts_except":
			if allowExcept {
				return *v, true
			}
			return "", false
		default:
			return "", false
		}
	}
	ls, ok1 := vis(body.LastSeen, cur.LastSeen, true)
	os, ok2 := vis(body.OnlineStatus, cur.OnlineStatus, true)
	pp, ok3 := vis(body.ProfilePhoto, cur.ProfilePhoto, false)
	pv, ok4 := vis(body.PhoneVisibility, cur.PhoneVisibility, false)
	pf, ok5 := vis(body.PhoneFindable, cur.PhoneFindable, false)
	if !ok1 || !ok2 || !ok3 || !ok4 || !ok5 {
		writeErr(w, http.StatusBadRequest, "invalid_input", "invalid visibility value")
		return
	}
	rr := cur.ReadReceipts
	if body.ReadReceipts != nil {
		rr = *body.ReadReceipts
	}
	dc := cur.Discoverable
	if body.Discoverable != nil {
		dc = *body.Discoverable
	}
	// Keep the legacy phone_discoverable boolean consistent with phone_findable
	// (anything except "nobody" counts as discoverable) so old readers still work.
	pd := pf != "nobody"
	if body.PhoneDiscoverable != nil {
		pd = *body.PhoneDiscoverable
	}
	p, err := d.St.Q.UpsertPrivacy(r.Context(), db.UpsertPrivacyParams{
		UserID: uid, LastSeen: ls, OnlineStatus: os, ProfilePhoto: pp,
		ReadReceipts: rr, PhoneDiscoverable: pd, Discoverable: dc,
		PhoneVisibility: pv, PhoneFindable: pf,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not save privacy settings")
		return
	}

	// Replace the "my contacts except…" exclusion list when the client sends one
	// (whole-set semantics: sending [] clears it). Skipped entirely when omitted,
	// so unrelated privacy edits leave the list untouched.
	if body.LastSeenExcept != nil {
		txErr := d.St.WithTx(r.Context(), func(q *db.Queries) error {
			if e := q.ClearLastSeenExceptions(r.Context(), uid); e != nil {
				return e
			}
			seen := map[uuid.UUID]bool{}
			for _, s := range *body.LastSeenExcept {
				ex, perr := uuid.Parse(strings.TrimSpace(s))
				if perr != nil || ex == uid || seen[ex] {
					continue // skip malformed, self, and duplicates
				}
				seen[ex] = true
				if e := q.AddLastSeenException(r.Context(), db.AddLastSeenExceptionParams{UserID: uid, ExcludedID: ex}); e != nil {
					return e
				}
			}
			return nil
		})
		if txErr != nil {
			writeErr(w, http.StatusInternalServerError, "db_error", "could not save exception list")
			return
		}
	}

	except, _ := d.St.Q.ListLastSeenExceptions(r.Context(), uid)
	writeJSON(w, http.StatusOK, privacyJSON(p, except))
}
