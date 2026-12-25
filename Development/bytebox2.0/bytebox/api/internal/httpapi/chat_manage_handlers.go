package httpapi

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/google/uuid"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// memberOr403 confirms the caller is a member of the conversation, returning
// the conversation id or writing a 403/404.
func (d *Deps) memberOr403(w http.ResponseWriter, r *http.Request) (uuid.UUID, uuid.UUID, bool) {
	uid, _ := userID(r)
	cid, ok := urlID(w, r)
	if !ok {
		return uuid.Nil, uuid.Nil, false
	}
	if _, err := d.St.Q.GetConversationMember(r.Context(), db.GetConversationMemberParams{ConversationID: cid, UserID: uid}); err != nil {
		writeErr(w, http.StatusForbidden, "not_member", "not a member of this conversation")
		return uuid.Nil, uuid.Nil, false
	}
	return cid, uid, true
}

// handleDeleteConversation lets a group owner delete the whole group for everyone
// (cascades members/messages/pins/invites). This is also how an owner "leaves" —
// RemoveConversationMember excludes owners, so deletion is the owner's exit.
func (d *Deps) handleDeleteConversation(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	cid, ok := urlID(w, r)
	if !ok {
		return
	}
	m, err := d.St.Q.GetConversationMember(r.Context(), db.GetConversationMemberParams{ConversationID: cid, UserID: uid})
	if err != nil {
		writeErr(w, http.StatusForbidden, "not_member", "not a member of this conversation")
		return
	}
	// Groups: owner-only delete. Direct/saved chats: either party can delete it.
	conv, cErr := d.St.Q.GetConversation(r.Context(), cid)
	if cErr == nil && conv.Kind == "group" && m.Role != "owner" {
		writeErr(w, http.StatusForbidden, "forbidden", "only the group owner can delete it")
		return
	}
	if err := d.St.Q.DeleteConversation(r.Context(), cid); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not delete conversation")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// handleClearConversationHistory deletes every message in a conversation the
// caller belongs to (Telegram "Clear history"), keeping the chat itself.
func (d *Deps) handleClearConversationHistory(w http.ResponseWriter, r *http.Request) {
	cid, _, ok := d.memberOr403(w, r)
	if !ok {
		return
	}
	if err := d.St.Q.ClearConversationMessages(r.Context(), cid); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not clear history")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (d *Deps) handlePinConversation(w http.ResponseWriter, r *http.Request) {
	d.setPinned(w, r, true)
}
func (d *Deps) handleUnpinConversation(w http.ResponseWriter, r *http.Request) {
	d.setPinned(w, r, false)
}
func (d *Deps) setPinned(w http.ResponseWriter, r *http.Request, pinned bool) {
	cid, uid, ok := d.memberOr403(w, r)
	if !ok {
		return
	}
	// Plan cap (BUG_046), enforced on the way IN only. Unpinning is never
	// blocked, and pins already above the cap are left alone: a user who
	// downgrades keeps their arrangement and chooses what to drop, instead of
	// the server silently deleting pins they set while paying.
	if pinned {
		limit := d.limitsFor(r.Context(), uid).MaxPinnedChats
		n, err := d.St.Q.CountPinnedConversations(r.Context(), db.CountPinnedConversationsParams{
			UserID: uid, ExceptConversationID: cid,
		})
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "db_error", "could not update conversation")
			return
		}
		if int(n) >= limit {
			writeErr(w, http.StatusConflict, "pin_limit_reached",
				"You can pin up to "+strconv.Itoa(limit)+" chats. Unpin one first, or upgrade for more.")
			return
		}
	}
	if err := d.St.Q.SetConversationPinned(r.Context(), db.SetConversationPinnedParams{ConversationID: cid, UserID: uid, Pinned: pinned}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not update conversation")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (d *Deps) handleArchiveConversation(w http.ResponseWriter, r *http.Request) {
	d.setArchived(w, r, true)
}
func (d *Deps) handleUnarchiveConversation(w http.ResponseWriter, r *http.Request) {
	d.setArchived(w, r, false)
}
func (d *Deps) setArchived(w http.ResponseWriter, r *http.Request, archived bool) {
	cid, uid, ok := d.memberOr403(w, r)
	if !ok {
		return
	}
	if err := d.St.Q.SetConversationArchived(r.Context(), db.SetConversationArchivedParams{ConversationID: cid, UserID: uid, Archived: archived}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not update conversation")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// handleSearchConversationMessages finds messages in a conversation by body.
func (d *Deps) handleSearchConversationMessages(w http.ResponseWriter, r *http.Request) {
	cid, _, ok := d.memberOr403(w, r)
	if !ok {
		return
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if len(q) < 2 {
		writeErr(w, http.StatusBadRequest, "invalid_input", "enter at least 2 characters")
		return
	}
	rows, err := d.St.Q.SearchConversationMessages(r.Context(), db.SearchConversationMessagesParams{
		ConversationID: cid, Q: "%" + q + "%",
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not search messages")
		return
	}
	out := make([]map[string]any, 0, len(rows))
	for _, m := range rows {
		out = append(out, messageJSON(m))
	}
	writeJSON(w, http.StatusOK, map[string]any{"messages": out})
}
