package httpapi

import (
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// handleMuteConversation toggles the caller's push mute for a conversation (DM or
// group). Muted → messages still arrive over realtime, just no push. Members only.
func (d *Deps) handleMuteConversation(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	cid, ok := urlID(w, r)
	if !ok {
		return
	}
	if _, e := d.St.Q.GetConversationMember(r.Context(), db.GetConversationMemberParams{ConversationID: cid, UserID: uid}); e != nil {
		writeErr(w, http.StatusForbidden, "forbidden", "not a member of this conversation")
		return
	}
	var body struct {
		Muted bool `json:"muted"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if err := d.St.Q.SetConversationMuted(r.Context(), db.SetConversationMutedParams{ConversationID: cid, UserID: uid, Muted: body.Muted}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not update mute")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"muted": body.Muted})
}

// handleConversationMedia lists files shared in a conversation, newest first —
// powers the "Media" tab on a user profile. Members only.
func (d *Deps) handleConversationMedia(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	cid, ok := urlID(w, r)
	if !ok {
		return
	}
	if _, e := d.St.Q.GetConversationMember(r.Context(), db.GetConversationMemberParams{ConversationID: cid, UserID: uid}); e != nil {
		writeErr(w, http.StatusForbidden, "forbidden", "not a member of this conversation")
		return
	}
	files, err := d.St.Q.ListConversationMedia(r.Context(), cid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load media")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"files": filesOut(files)})
}

// handleMutualGroups lists the group conversations the caller shares with {id} —
// the "groups in common" section on a user profile.
func (d *Deps) handleMutualGroups(w http.ResponseWriter, r *http.Request) {
	me, _ := userID(r)
	other, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "invalid user id")
		return
	}
	rows, err := d.St.Q.ListMutualGroups(r.Context(), db.ListMutualGroupsParams{Me: me, Other: other})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load groups")
		return
	}
	out := make([]map[string]any, 0, len(rows))
	for _, g := range rows {
		out = append(out, map[string]any{
			"id": g.ID, "title": g.Title, "has_avatar": g.HasAvatar, "member_count": g.MemberCount,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"groups": out})
}
