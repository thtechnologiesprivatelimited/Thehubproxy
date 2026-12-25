package httpapi

import (
	"context"
	"net/http"
	"strings"

	"github.com/google/uuid"

	"github.com/netsphereofficial-jpg/bytebox-api/internal/msg91widget"
	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// ── Public profile + relation helpers ───────────────────────────────────────

type pubUser struct {
	id       uuid.UUID
	name     string
	username *string
	avatar   *string
}

func publicUserJSON(id uuid.UUID, name string, username, avatar *string, relation string) map[string]any {
	return map[string]any{
		"id":         id,
		"name":       name,
		"username":   username,
		"avatar_url": avatar,
		"relation":   relation, // none | requested | incoming | contact | blocked
	}
}

// relationTo classifies how [me] currently relates to [them], so the Add screen
// can render the right button (Add / Requested / Accept / Message).
func (d *Deps) relationTo(ctx context.Context, me, them uuid.UUID) string {
	if blocked, _ := d.St.Q.IsBlockedBetween(ctx, db.IsBlockedBetweenParams{A: me, B: them}); blocked {
		return "blocked"
	}
	if isC, _ := d.St.Q.IsContact(ctx, db.IsContactParams{UserID: me, PeerID: them}); isC {
		return "contact"
	}
	if req, err := d.St.Q.GetContactRequestBetween(ctx, db.GetContactRequestBetweenParams{Requester: me, Recipient: them}); err == nil && req.Status == "pending" {
		return "requested"
	}
	if req, err := d.St.Q.GetContactRequestBetween(ctx, db.GetContactRequestBetweenParams{Requester: them, Recipient: me}); err == nil && req.Status == "pending" {
		return "incoming"
	}
	return "none"
}

// handleSearchUsers finds users by @username, exact email, or a fuzzy
// name/username match. Excludes the caller and anyone who blocked them.
//
// Discovery by an arbitrary phone number was REMOVED here (product decision):
// it let anyone walk the number space and confirm which numbers hold a ByteBox
// account, and it returned that account's profile. Address-book contact sync
// (/v1/contacts/match) remains the supported way to find people you know.
func (d *Deps) handleSearchUsers(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	q := strings.TrimPrefix(strings.TrimSpace(r.URL.Query().Get("q")), "@")
	if len(q) < 2 {
		writeErr(w, http.StatusBadRequest, "invalid_input", "enter at least 2 characters")
		return
	}
	ctx := r.Context()
	seen := map[uuid.UUID]bool{}
	var results []pubUser
	add := func(id uuid.UUID, name string, un, av *string) {
		if id == uid || seen[id] {
			return
		}
		seen[id] = true
		results = append(results, pubUser{id, name, un, av})
	}

	if strings.Contains(q, "@") && strings.Contains(q, ".") {
		if u, err := d.St.Q.GetUserByEmail(ctx, strPtr(strings.ToLower(q))); err == nil {
			add(u.ID, u.DisplayName, u.Username, u.AvatarUrl)
		}
	}
	if u, err := d.St.Q.GetUserByUsername(ctx, strPtr(strings.ToLower(q))); err == nil {
		add(u.ID, u.DisplayName, u.Username, u.AvatarUrl)
	}
	// Fuzzy fallback. Two anti-enumeration guards, both deliberate:
	//   · 3-character minimum (exact @username / email lookups above still work
	//     at 2) — a 2-char prefix sweep enumerates a large slice of the userbase;
	//   · skipped entirely for phone-shaped input, because the SQL still
	//     prefix-matches usernames and a typed-out number would walk straight
	//     back into the by-phone lookup this handler just dropped.
	// Qpre is prefix-anchored (username only); Q stays a substring but the SQL
	// restricts it to the caller's own contacts.
	if len([]rune(q)) >= 3 && !looksLikePhone(q) {
		pattern := "%" + q + "%"
		prefix := q + "%"
		if rows, err := d.St.Q.SearchUsersByName(ctx, db.SearchUsersByNameParams{Me: uid, Q: pattern, Qpre: &prefix}); err == nil {
			for _, row := range rows {
				add(row.ID, row.DisplayName, row.Username, row.AvatarUrl)
			}
		}
	}

	// Privacy: search results are strangers by definition, so no raw
	// display_name may leave here — viewerName hands back the saved alias for a
	// contact and falls back to @username when the stored name is a phone
	// number or an email. contactNames is loaded ONCE, not per row.
	contacts := d.contactNames(ctx, uid)
	out := make([]map[string]any, 0, len(results))
	for _, u := range results {
		out = append(out, publicUserJSON(u.id, viewerName(uid, u.id, u.name, u.username, contacts), u.username, u.avatar, d.relationTo(ctx, uid, u.id)))
	}
	writeJSON(w, http.StatusOK, map[string]any{"users": out})
}

// contactNames returns peer_id → saved alias (nil when none) for everyone the
// caller has as a contact. Powers relation-gated name display: contacts see
// the saved/real name, strangers see phone-numbers-as-names masked.
func (d *Deps) contactNames(ctx context.Context, uid uuid.UUID) map[uuid.UUID]*string {
	rows, err := d.St.Q.ListContactRelations(ctx, uid)
	if err != nil {
		return map[uuid.UUID]*string{}
	}
	m := make(map[uuid.UUID]*string, len(rows))
	for _, r := range rows {
		m[r.PeerID] = r.Alias
	}
	return m
}

// nameForViewer and maskPhoneish lived here. Both are GONE — replaced by
// viewerName in identity.go. Do not bring them back: masking to "+91•••••10"
// still handed out the country code, the length and the last two digits, and
// nameForViewer returned the fully RAW name to anyone holding you as a contact.

// handleSuggestedUsers returns discoverable users the caller doesn't know yet
// (no relationship in either direction, no existing direct chat), most
// recently active first. Powers the Suggested section on the Chats tab.
func (d *Deps) handleSuggestedUsers(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	limit := queryInt(r, "limit", 20)
	if limit < 1 || limit > 50 {
		limit = 20
	}
	offset := queryInt(r, "offset", 0)
	if offset < 0 {
		offset = 0
	}
	rows, err := d.St.Q.ListSuggestedUsers(r.Context(), db.ListSuggestedUsersParams{
		Me: uid, Lim: limit, Off: offset,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load suggestions")
		return
	}
	// Privacy: this feed is unsolicited and shows people the caller has no
	// relationship with, so it was the widest phone-number-as-name leak in the
	// app. Everything goes through viewerName; the alias map is loaded once.
	contacts := d.contactNames(r.Context(), uid)
	out := make([]map[string]any, 0, len(rows))
	for _, u := range rows {
		j := publicUserJSON(u.ID, viewerName(uid, u.ID, u.DisplayName, u.Username, contacts), u.Username, u.AvatarUrl, "none")
		j["bio"] = u.Bio
		out = append(out, j)
	}
	writeJSON(w, http.StatusOK, map[string]any{"users": out})
}

// handleGetUserProfile returns a single user's public profile + the caller's
// relation to them. Used to resolve a scanned QR code (which carries a user id)
// into a profile + the right action.
func (d *Deps) handleGetUserProfile(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	u, err := d.St.Q.GetUserByID(r.Context(), id)
	if err != nil || u.Status != "active" {
		writeErr(w, http.StatusNotFound, "not_found", "no such user")
		return
	}
	rel := "self"
	name := u.DisplayName // own profile: the caller may always see their own name
	if id != uid {
		rel = d.relationTo(r.Context(), uid, id)
		// Privacy: a scanned QR code resolves to any user id, so this is reachable
		// by a stranger — never hand back the raw display_name.
		name = viewerName(uid, id, u.DisplayName, u.Username, d.contactNames(r.Context(), uid))
	}
	j := publicUserJSON(u.ID, name, u.Username, u.AvatarUrl, rel)
	if u.Bio != nil {
		j["bio"] = *u.Bio
	}
	// Phone: always for self; otherwise only when the owner's "who can see my
	// number" setting permits this viewer (Telegram-style, enforced server-side).
	if u.Phone != nil {
		if id == uid || d.visibleTo(r.Context(), id, uid, d.loadPrivacy(r.Context(), id).PhoneVisibility) {
			j["phone"] = *u.Phone
		}
	}
	writeJSON(w, http.StatusOK, j)
}

// handleSearchByPhone resolves a single E.164 number to a user, honouring the
// owner's "who can find me by phone number" setting. Returns 404 (never a hint)
// when the number isn't registered or the owner isn't findable by this viewer.
func (d *Deps) handleSearchByPhone(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	phone := msg91widget.NormalizePhone(strings.TrimSpace(r.URL.Query().Get("phone")))
	if len(phone) < 8 {
		writeErr(w, http.StatusBadRequest, "invalid_input", "enter a valid phone number")
		return
	}
	u, err := d.St.Q.GetUserByPhone(r.Context(), &phone)
	if err != nil || u.Status != "active" || u.ID == uid {
		writeErr(w, http.StatusNotFound, "not_found", "no account found for that number")
		return
	}
	if blocked, _ := d.St.Q.IsBlockedBetween(r.Context(), db.IsBlockedBetweenParams{A: uid, B: u.ID}); blocked {
		writeErr(w, http.StatusNotFound, "not_found", "no account found for that number")
		return
	}
	// "Who can find me by phone number" — nobody / contacts / everyone.
	if !d.visibleTo(r.Context(), u.ID, uid, d.loadPrivacy(r.Context(), u.ID).PhoneFindable) {
		writeErr(w, http.StatusNotFound, "not_found", "no account found for that number")
		return
	}
	rel := d.relationTo(r.Context(), uid, u.ID)
	// Privacy: the viewer knows the number already (they typed it), but that is
	// no reason to hand back a second person's raw stored name.
	name := viewerName(uid, u.ID, u.DisplayName, u.Username, d.contactNames(r.Context(), uid))
	j := publicUserJSON(u.ID, name, u.Username, u.AvatarUrl, rel)
	// They searched by the number, so surfacing it back is fine (still respects
	// the separate "who can see my number" gate for the full profile view).
	if u.Phone != nil {
		j["phone"] = *u.Phone
	}
	writeJSON(w, http.StatusOK, j)
}

// ── Connection requests ─────────────────────────────────────────────────────

func (d *Deps) handleSendContactRequest(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	var body struct {
		UserID  string `json:"user_id"`
		Message string `json:"message"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	peer, err := uuid.Parse(strings.TrimSpace(body.UserID))
	if err != nil || peer == uid {
		writeErr(w, http.StatusBadRequest, "invalid_input", "a valid user_id is required")
		return
	}
	ctx := r.Context()
	if _, err := d.St.Q.GetUserByID(ctx, peer); err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "no such user")
		return
	}
	if blocked, _ := d.St.Q.IsBlockedBetween(ctx, db.IsBlockedBetweenParams{A: uid, B: peer}); blocked {
		writeErr(w, http.StatusForbidden, "blocked", "can't connect with this user")
		return
	}
	if isC, _ := d.St.Q.IsContact(ctx, db.IsContactParams{UserID: uid, PeerID: peer}); isC {
		writeErr(w, http.StatusConflict, "already_contacts", "already in your contacts")
		return
	}
	// If THEY already requested ME, accept it instead of creating a duplicate.
	if inc, err := d.St.Q.GetContactRequestBetween(ctx, db.GetContactRequestBetweenParams{Requester: peer, Recipient: uid}); err == nil && inc.Status == "pending" {
		d.acceptRequest(ctx, inc)
		writeJSON(w, http.StatusOK, map[string]any{"status": "accepted"})
		return
	}
	if _, err := d.St.Q.UpsertContactRequest(ctx, db.UpsertContactRequestParams{
		Requester: uid, Recipient: peer, Message: strings.TrimSpace(body.Message),
	}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not send request")
		return
	}
	// Privacy: this banner lands on a STRANGER's lock screen — nameOf is what
	// stops it reading "+919812345678 wants to connect".
	name := d.nameOf(ctx, uid)
	d.notify(ctx, peer, "contact_request", "New connection request", name+" wants to connect", "/requests")
	writeJSON(w, http.StatusOK, map[string]any{"status": "requested"})
}

func (d *Deps) handleListContactRequests(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	ctx := r.Context()
	// Privacy: an incoming request comes from someone the caller does NOT know
	// yet, so this list was rendering strangers' signup phone numbers as their
	// name. The guard lives inside the closure so neither direction can skip it;
	// the alias map is loaded once per request, never per row.
	contacts := d.contactNames(ctx, uid)
	out := func(id, peerID uuid.UUID, displayName string, un, av *string, msg, status string, created any) map[string]any {
		return map[string]any{
			"id": id, "user": publicUserJSON(peerID, viewerName(uid, peerID, displayName, un, contacts), un, av, ""),
			"message": msg, "status": status, "created_at": created,
		}
	}
	if r.URL.Query().Get("direction") == "outgoing" {
		rows, err := d.St.Q.ListOutgoingRequests(ctx, uid)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "db_error", "could not load requests")
			return
		}
		list := make([]map[string]any, 0, len(rows))
		for _, x := range rows {
			list = append(list, out(x.ID, x.UserID, x.DisplayName, x.Username, x.AvatarUrl, x.Message, x.Status, x.CreatedAt))
		}
		writeJSON(w, http.StatusOK, map[string]any{"requests": list})
		return
	}
	rows, err := d.St.Q.ListIncomingRequests(ctx, uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load requests")
		return
	}
	list := make([]map[string]any, 0, len(rows))
	for _, x := range rows {
		list = append(list, out(x.ID, x.UserID, x.DisplayName, x.Username, x.AvatarUrl, x.Message, x.Status, x.CreatedAt))
	}
	writeJSON(w, http.StatusOK, map[string]any{"requests": list})
}

func (d *Deps) handleAcceptContactRequest(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	req, err := d.St.Q.GetContactRequest(ctx, id)
	if err != nil || req.RecipientID != uid || req.Status != "pending" {
		writeErr(w, http.StatusNotFound, "not_found", "request not found")
		return
	}
	d.acceptRequest(ctx, req)
	writeJSON(w, http.StatusOK, map[string]any{"status": "accepted"})
}

// acceptRequest marks a request accepted and wires up the mutual contact rows.
func (d *Deps) acceptRequest(ctx context.Context, req db.ContactRequest) {
	_, _ = d.St.Q.SetContactRequestStatus(ctx, db.SetContactRequestStatusParams{ID: req.ID, Status: "accepted"})
	_ = d.St.Q.AddRelationship(ctx, db.AddRelationshipParams{UserID: req.RequesterID, PeerID: req.RecipientID, Kind: "contact"})
	_ = d.St.Q.AddRelationship(ctx, db.AddRelationshipParams{UserID: req.RecipientID, PeerID: req.RequesterID, Kind: "contact"})
	// Privacy: same rail as the request notification above (they are contacts by
	// the time this fires, but the body is a push payload — keep it safe).
	name := d.nameOf(ctx, req.RecipientID)
	d.notify(ctx, req.RequesterID, "contact_request", "Request accepted", name+" accepted your request", "/contacts")
}

func (d *Deps) handleRejectContactRequest(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	req, err := d.St.Q.GetContactRequest(ctx, id)
	if err != nil || req.RecipientID != uid || req.Status != "pending" {
		writeErr(w, http.StatusNotFound, "not_found", "request not found")
		return
	}
	_, _ = d.St.Q.SetContactRequestStatus(ctx, db.SetContactRequestStatusParams{ID: id, Status: "rejected"})
	w.WriteHeader(http.StatusNoContent)
}

func (d *Deps) handleCancelContactRequest(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	req, err := d.St.Q.GetContactRequest(ctx, id)
	if err != nil || req.RequesterID != uid || req.Status != "pending" {
		writeErr(w, http.StatusNotFound, "not_found", "request not found")
		return
	}
	_, _ = d.St.Q.SetContactRequestStatus(ctx, db.SetContactRequestStatusParams{ID: id, Status: "canceled"})
	w.WriteHeader(http.StatusNoContent)
}

// ── Reports ─────────────────────────────────────────────────────────────────

func (d *Deps) handleReportUser(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	var body struct {
		TargetUserID    string `json:"target_user_id"`
		TargetMessageID string `json:"target_message_id"`
		Reason          string `json:"reason"`
		Details         string `json:"details"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	var tu, tm *uuid.UUID
	if s := strings.TrimSpace(body.TargetUserID); s != "" {
		if id, err := uuid.Parse(s); err == nil {
			tu = &id
		}
	}
	if s := strings.TrimSpace(body.TargetMessageID); s != "" {
		if id, err := uuid.Parse(s); err == nil {
			tm = &id
		}
	}
	if tu == nil && tm == nil {
		writeErr(w, http.StatusBadRequest, "invalid_input", "a target_user_id or target_message_id is required")
		return
	}
	if _, err := d.St.Q.CreateUserReport(r.Context(), db.CreateUserReportParams{
		Reporter: uid, TargetUser: tu, TargetMessage: tm,
		Reason: strings.TrimSpace(body.Reason), Details: strings.TrimSpace(body.Details),
	}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not submit report")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"status": "received"})
}

// displayNameOf is a thin shim kept only so the remaining callers in
// comments_handlers.go and reactions_handlers.go keep compiling. It no longer
// returns the raw display_name — that is exactly what put phone numbers into
// notification bodies and push banners sent to strangers. Prefer d.nameOf
// directly; delete this once the last caller is converted.
func (d *Deps) displayNameOf(ctx context.Context, id uuid.UUID) string {
	return d.nameOf(ctx, id)
}
