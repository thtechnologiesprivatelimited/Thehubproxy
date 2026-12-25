package httpapi

import (
	"errors"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// groupAdminOr403 confirms the caller owns/administers a GROUP conversation
// (member management is only valid for groups, not 1:1 chats).
func (d *Deps) groupAdminOr403(w http.ResponseWriter, r *http.Request) (uuid.UUID, uuid.UUID, bool) {
	uid, _ := userID(r)
	cid, ok := urlID(w, r)
	if !ok {
		return uuid.Nil, uuid.Nil, false
	}
	c, err := d.St.Q.GetConversation(r.Context(), cid)
	if err != nil || c.Kind != "group" {
		writeErr(w, http.StatusBadRequest, "not_group", "not a group conversation")
		return uuid.Nil, uuid.Nil, false
	}
	m, err := d.St.Q.GetConversationMember(r.Context(), db.GetConversationMemberParams{ConversationID: cid, UserID: uid})
	if err != nil || (m.Role != "owner" && m.Role != "admin") {
		writeErr(w, http.StatusForbidden, "forbidden", "only the group owner or admins can do that")
		return uuid.Nil, uuid.Nil, false
	}
	return cid, uid, true
}

// handleAddGroupMember adds a user to a group (admins only).
func (d *Deps) handleAddGroupMember(w http.ResponseWriter, r *http.Request) {
	cid, _, ok := d.groupAdminOr403(w, r)
	if !ok {
		return
	}
	var body struct {
		UserID string `json:"user_id"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	target, err := uuid.Parse(strings.TrimSpace(body.UserID))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_input", "a valid user_id is required")
		return
	}
	if _, err := d.St.Q.GetUserByID(r.Context(), target); err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "no such user")
		return
	}
	if _, err := d.joinGroupLimited(r.Context(), cid, target, "member"); err != nil {
		if errors.Is(err, errAtCapacity) {
			writeCapacityErr(w, "group", d.MaxGroupMembers)
			return
		}
		writeErr(w, http.StatusInternalServerError, "db_error", "could not add member")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// handleRemoveGroupMember removes a member (admins), or lets a member leave (self).
func (d *Deps) handleRemoveGroupMember(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	cid, ok := urlID(w, r)
	if !ok {
		return
	}
	c, err := d.St.Q.GetConversation(r.Context(), cid)
	if err != nil || c.Kind != "group" {
		writeErr(w, http.StatusBadRequest, "not_group", "not a group conversation")
		return
	}
	target, err := uuid.Parse(chi.URLParam(r, "userId"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "invalid user id")
		return
	}
	// Self-leave is always allowed; removing someone else requires admin/owner.
	if target != uid {
		m, e := d.St.Q.GetConversationMember(r.Context(), db.GetConversationMemberParams{ConversationID: cid, UserID: uid})
		if e != nil || (m.Role != "owner" && m.Role != "admin") {
			writeErr(w, http.StatusForbidden, "forbidden", "only the group owner or admins can remove members")
			return
		}
	}
	if err := d.St.Q.RemoveConversationMember(r.Context(), db.RemoveConversationMemberParams{ConversationID: cid, UserID: target}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not remove member")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// handleSetGroupMemberRole promotes/demotes a group member (owner/admin; not owner).
func (d *Deps) handleSetGroupMemberRole(w http.ResponseWriter, r *http.Request) {
	cid, _, ok := d.groupAdminOr403(w, r)
	if !ok {
		return
	}
	target, err := uuid.Parse(chi.URLParam(r, "userId"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "invalid user id")
		return
	}
	var body struct {
		Role string `json:"role"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if body.Role != "admin" && body.Role != "member" {
		writeErr(w, http.StatusBadRequest, "invalid_input", "role must be admin or member")
		return
	}
	if err := d.St.Q.SetGroupMemberRole(r.Context(), db.SetGroupMemberRoleParams{ConversationID: cid, UserID: target, Role: body.Role}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not update role")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// handleCreateGroupInvite mints a group invite link (any member can invite).
func (d *Deps) handleCreateGroupInvite(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	cid, ok := urlID(w, r)
	if !ok {
		return
	}
	c, err := d.St.Q.GetConversation(r.Context(), cid)
	if err != nil || c.Kind != "group" {
		writeErr(w, http.StatusBadRequest, "not_group", "not a group conversation")
		return
	}
	if _, e := d.St.Q.GetConversationMember(r.Context(), db.GetConversationMemberParams{ConversationID: cid, UserID: uid}); e != nil {
		writeErr(w, http.StatusForbidden, "forbidden", "only members can invite")
		return
	}
	var body struct {
		MaxUses int32 `json:"max_uses"`
	}
	_ = readJSON(w, r, &body)
	inv, err := d.St.Q.CreateConversationInvite(r.Context(), db.CreateConversationInviteParams{
		ConversationID: cid, Token: randomToken(12), CreatedBy: &uid, MaxUses: body.MaxUses,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not create invite")
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"token": inv.Token, "url": "https://byteboxapp.com/g/" + inv.Token})
}

// handleJoinGroupByInvite joins a group via an invite token.
func (d *Deps) handleJoinGroupByInvite(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	var body struct {
		Token string `json:"token"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	inv, err := d.St.Q.GetConversationInviteByToken(r.Context(), strings.TrimSpace(body.Token))
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "invalid invite link")
		return
	}
	if inv.MaxUses > 0 && inv.Uses >= inv.MaxUses {
		writeErr(w, http.StatusGone, "expired", "this invite link has been used up")
		return
	}
	added, err := d.joinGroupLimited(r.Context(), inv.ConversationID, uid, "member")
	if err != nil {
		if errors.Is(err, errAtCapacity) {
			writeCapacityErr(w, "group", d.MaxGroupMembers)
			return
		}
		writeErr(w, http.StatusInternalServerError, "db_error", "could not join group")
		return
	}
	if added {
		_ = d.St.Q.IncConversationInviteUses(r.Context(), inv.ID)
	}
	writeJSON(w, http.StatusOK, map[string]any{"conversation_id": inv.ConversationID})
}
