package httpapi

import (
	"net/http"
	"strings"

	"github.com/google/uuid"

	"github.com/netsphereofficial-jpg/bytebox-api/internal/msg91widget"
	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// relationshipUserJSON is the minimal public profile returned in contact/block lists.
// alias is the caller's saved name for the peer (Telegram-style); clients show
// alias when set, display_name otherwise.
func relationshipUserJSON(row db.ListRelationshipsRow) map[string]any {
	return map[string]any{
		"id": row.ID,
		// PRIVACY: safeName, never the raw display_name — a blocked user is by
		// definition not someone you should be handed a phone number for. The
		// caller's own alias still ships separately in "alias" below and the
		// client keeps preferring it, so nothing regresses for real contacts.
		"name":       safeName(row.DisplayName, row.Username),
		"username":   row.Username,
		"avatar_url": row.AvatarUrl,
		"since":      row.CreatedAt,
		"alias":      row.Alias,
	}
}

// listRelationships returns the caller's contacts or blocked users for the given kind.
func (d *Deps) listRelationships(w http.ResponseWriter, r *http.Request, kind, key string) {
	uid, _ := userID(r)
	rows, err := d.St.Q.ListRelationships(r.Context(), db.ListRelationshipsParams{UserID: uid, Kind: kind})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load "+key)
		return
	}
	out := make([]map[string]any, 0, len(rows))
	for _, row := range rows {
		out = append(out, relationshipUserJSON(row))
	}
	writeJSON(w, http.StatusOK, map[string]any{key: out})
}

// peerFromBody parses {user_id} and validates it's a real, non-self user.
func (d *Deps) peerFromBody(w http.ResponseWriter, r *http.Request, uid uuid.UUID) (uuid.UUID, bool) {
	var body struct {
		UserID string `json:"user_id"`
	}
	if !readJSON(w, r, &body) {
		return uuid.Nil, false
	}
	peer, err := uuid.Parse(strings.TrimSpace(body.UserID))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_input", "a valid user_id is required")
		return uuid.Nil, false
	}
	if peer == uid {
		writeErr(w, http.StatusBadRequest, "self", "that's you")
		return uuid.Nil, false
	}
	if _, err := d.St.Q.GetUserByID(r.Context(), peer); err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "no such user")
		return uuid.Nil, false
	}
	return peer, true
}

func (d *Deps) handleListContacts(w http.ResponseWriter, r *http.Request) {
	d.listRelationships(w, r, "contact", "contacts")
}

func (d *Deps) handleListBlocks(w http.ResponseWriter, r *http.Request) {
	d.listRelationships(w, r, "blocked", "blocked")
}

func (d *Deps) handleAddContact(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	var body struct {
		UserID string `json:"user_id"`
		Alias  string `json:"alias"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	peer, err := uuid.Parse(strings.TrimSpace(body.UserID))
	if err != nil || peer == uid {
		writeErr(w, http.StatusBadRequest, "invalid_input", "a valid user_id is required")
		return
	}
	if _, err := d.St.Q.GetUserByID(r.Context(), peer); err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "no such user")
		return
	}
	var alias *string
	if a := strings.TrimSpace(body.Alias); a != "" {
		alias = &a
	}
	if err := d.St.Q.UpsertContactWithAlias(r.Context(), db.UpsertContactWithAliasParams{UserID: uid, PeerID: peer, Alias: alias}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not add contact")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// handleMatchContacts resolves the caller's device phone book to registered
// users (Telegram-style contact sync). Each match is saved as a contact with
// the phone-book name as its alias. Numbers are normalized server-side; users
// with "find me by phone number" off never match.
func (d *Deps) handleMatchContacts(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	var body struct {
		Contacts []struct {
			Phone string `json:"phone"`
			Name  string `json:"name"`
		} `json:"contacts"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if len(body.Contacts) == 0 {
		writeJSON(w, http.StatusOK, map[string]any{"matched": []any{}})
		return
	}
	if len(body.Contacts) > 2000 {
		writeErr(w, http.StatusBadRequest, "invalid_input", "too many contacts in one batch (max 2000)")
		return
	}
	nameByPhone := make(map[string]string, len(body.Contacts))
	phones := make([]string, 0, len(body.Contacts))
	for _, c := range body.Contacts {
		p := msg91widget.NormalizePhone(c.Phone)
		if len(p) < 8 { // "+" plus at least 7 digits
			continue
		}
		if _, dup := nameByPhone[p]; !dup {
			phones = append(phones, p)
		}
		if n := strings.TrimSpace(c.Name); n != "" && nameByPhone[p] == "" {
			nameByPhone[p] = n
		}
	}
	ctx := r.Context()
	rows, err := d.St.Q.MatchUsersByPhones(ctx, db.MatchUsersByPhonesParams{Me: uid, Phones: phones})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not match contacts")
		return
	}
	out := make([]map[string]any, 0, len(rows))
	for _, u := range rows {
		var alias *string
		phone := ""
		if u.Phone != nil {
			phone = *u.Phone
			if n := nameByPhone[phone]; n != "" {
				alias = &n
			}
		}
		_ = d.St.Q.UpsertContactWithAlias(ctx, db.UpsertContactWithAliasParams{UserID: uid, PeerID: u.ID, Alias: alias})
		// PRIVACY: safeName on the NAME only. The matched user's display_name may
		// still be their own phone number (a pre-0051 row, or an import), and that
		// is a number the caller may not have. The "phone" field below is different
		// and stays as-is: it echoes back the number the caller sent us from their
		// own address book, which is how the client re-keys the match.
		j := publicUserJSON(u.ID, safeName(u.DisplayName, u.Username), u.Username, u.AvatarUrl, "contact")
		j["phone"] = phone
		j["alias"] = alias
		out = append(out, j)
	}
	writeJSON(w, http.StatusOK, map[string]any{"matched": out})
}

func (d *Deps) handleRemoveContact(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	peer, ok := urlID(w, r)
	if !ok {
		return
	}
	if err := d.St.Q.RemoveRelationship(r.Context(), db.RemoveRelationshipParams{UserID: uid, PeerID: peer, Kind: "contact"}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not remove contact")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (d *Deps) handleAddBlock(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	peer, ok := d.peerFromBody(w, r, uid)
	if !ok {
		return
	}
	if err := d.St.Q.AddRelationship(r.Context(), db.AddRelationshipParams{UserID: uid, PeerID: peer, Kind: "blocked"}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not block user")
		return
	}
	// Blocking removes any contact relationship in our direction.
	_ = d.St.Q.RemoveRelationship(r.Context(), db.RemoveRelationshipParams{UserID: uid, PeerID: peer, Kind: "contact"})
	w.WriteHeader(http.StatusNoContent)
}

func (d *Deps) handleRemoveBlock(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	peer, ok := urlID(w, r)
	if !ok {
		return
	}
	if err := d.St.Q.RemoveRelationship(r.Context(), db.RemoveRelationshipParams{UserID: uid, PeerID: peer, Kind: "blocked"}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not unblock user")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
