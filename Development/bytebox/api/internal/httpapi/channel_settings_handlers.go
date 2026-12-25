package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// hasChannelPerm reports whether uid may perform a named action on a channel.
// Owners hold every permission. Admins with no explicit perms row (legacy) also
// hold every permission, so existing admins keep working; once an owner sets
// perms, the named flag governs. Subscribers hold none.
func (d *Deps) hasChannelPerm(ctx context.Context, cid, uid uuid.UUID, perm string) bool {
	m, err := d.St.Q.GetChannelMember(ctx, db.GetChannelMemberParams{ChannelID: cid, UserID: uid})
	if err != nil {
		return false
	}
	if m.Role == "owner" {
		return true
	}
	if m.Role != "admin" {
		return false
	}
	if len(m.Perms) == 0 {
		return true // legacy admin: full rights until explicitly restricted
	}
	var p map[string]bool
	if json.Unmarshal(m.Perms, &p) != nil {
		return true
	}
	v, ok := p[perm]
	if !ok {
		return true // unspecified flag → allowed
	}
	return v
}

// isChannelAdmin reports whether uid is the owner or an admin of the channel.
func (d *Deps) isChannelAdmin(ctx context.Context, cid, uid uuid.UUID) bool {
	m, err := d.St.Q.GetChannelMember(ctx, db.GetChannelMemberParams{ChannelID: cid, UserID: uid})
	return err == nil && (m.Role == "owner" || m.Role == "admin")
}

// logChannelAction records an admin action to the channel's Recent Actions log
// (best-effort — a logging failure never blocks the action itself).
func (d *Deps) logChannelAction(ctx context.Context, cid, actor uuid.UUID, action, target string) {
	if len(target) > 140 {
		target = target[:140]
	}
	_ = d.St.Q.InsertChannelAdminLog(ctx, db.InsertChannelAdminLogParams{
		ChannelID: cid, ActorID: &actor, Action: action, Target: target,
	})
}

// channelPermOr403 gates an endpoint on a specific granular permission.
func (d *Deps) channelPermOr403(w http.ResponseWriter, r *http.Request, perm string) (uuid.UUID, uuid.UUID, bool) {
	uid, _ := userID(r)
	cid, ok := urlID(w, r)
	if !ok {
		return uuid.Nil, uuid.Nil, false
	}
	if !d.hasChannelPerm(r.Context(), cid, uid, perm) {
		writeErr(w, http.StatusForbidden, "forbidden", "you don't have permission to do that")
		return uuid.Nil, uuid.Nil, false
	}
	return cid, uid, true
}

// channelOwnerOr403 confirms the caller owns the channel in {id}.
func (d *Deps) channelOwnerOr403(w http.ResponseWriter, r *http.Request) (db.Channel, uuid.UUID, bool) {
	uid, _ := userID(r)
	cid, ok := urlID(w, r)
	if !ok {
		return db.Channel{}, uuid.Nil, false
	}
	c, err := d.St.Q.GetChannel(r.Context(), cid)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "channel not found")
		return db.Channel{}, uuid.Nil, false
	}
	if c.OwnerID != uid {
		writeErr(w, http.StatusForbidden, "forbidden", "only the channel owner can do that")
		return db.Channel{}, uuid.Nil, false
	}
	return c, uid, true
}

// handleUpdateChannelSettings toggles the join-approval / comments switches
// (owner/admin). Body: {join_approval?, comments_enabled?}.
func (d *Deps) handleUpdateChannelSettings(w http.ResponseWriter, r *http.Request) {
	cid, uid, ok := d.channelAdminOr403(w, r)
	if !ok {
		return
	}
	var body struct {
		JoinApproval    *bool `json:"join_approval"`
		CommentsEnabled *bool `json:"comments_enabled"`
		RestrictSharing *bool `json:"restrict_sharing"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	// Join approval is a private-channel feature only — reject enabling it on a
	// public channel (the client also hides the toggle for public channels).
	if body.JoinApproval != nil && *body.JoinApproval {
		if c, e := d.St.Q.GetChannel(r.Context(), cid); e == nil && c.Visibility == "public" {
			writeErr(w, http.StatusBadRequest, "invalid_state", "join approval is only available for private channels")
			return
		}
	}
	ch, err := d.St.Q.SetChannelFlags(r.Context(), db.SetChannelFlagsParams{
		ID: cid, JoinApproval: body.JoinApproval, CommentsEnabled: body.CommentsEnabled, RestrictSharing: body.RestrictSharing,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not update settings")
		return
	}
	// Label which setting changed for the Recent Actions log.
	label := "channel settings"
	switch {
	case body.JoinApproval != nil:
		label = "Approve new members"
	case body.CommentsEnabled != nil:
		label = "Comments"
	case body.RestrictSharing != nil:
		label = "Restrict saving content"
	}
	d.logChannelAction(r.Context(), cid, uid, "settings", label)
	writeJSON(w, http.StatusOK, channelJSON(ch))
}

// handleSetChannelAdminPerms sets an admin's granular permission flags (owner
// only). Body: {post,edit,delete,invite,members} — all booleans.
func (d *Deps) handleSetChannelAdminPerms(w http.ResponseWriter, r *http.Request) {
	c, _, ok := d.channelOwnerOr403(w, r)
	if !ok {
		return
	}
	target, err := uuid.Parse(chi.URLParam(r, "userId"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "invalid user id")
		return
	}
	m, err := d.St.Q.GetChannelMember(r.Context(), db.GetChannelMemberParams{ChannelID: c.ID, UserID: target})
	if err != nil || m.Role != "admin" {
		writeErr(w, http.StatusBadRequest, "not_admin", "permissions apply to admins only")
		return
	}
	var perms struct {
		Post    bool `json:"post"`
		Edit    bool `json:"edit"`
		Delete  bool `json:"delete"`
		Invite  bool `json:"invite"`
		Members bool `json:"members"`
	}
	if !readJSON(w, r, &perms) {
		return
	}
	raw, _ := json.Marshal(perms)
	if err := d.St.Q.SetChannelAdminPerms(r.Context(), db.SetChannelAdminPermsParams{
		ChannelID: c.ID, UserID: target, Perms: raw,
	}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not update permissions")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"perms": json.RawMessage(raw)})
}

// handleTransferChannelOwnership hands the channel to an existing admin/member
// (owner only). The new owner becomes 'owner', the old owner is demoted to
// 'admin'. Body: {user_id}.
func (d *Deps) handleTransferChannelOwnership(w http.ResponseWriter, r *http.Request) {
	c, uid, ok := d.channelOwnerOr403(w, r)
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
	if err != nil || target == uid {
		writeErr(w, http.StatusBadRequest, "invalid_input", "a valid new-owner user_id is required")
		return
	}
	if _, err := d.St.Q.GetChannelMember(r.Context(), db.GetChannelMemberParams{ChannelID: c.ID, UserID: target}); err != nil {
		writeErr(w, http.StatusBadRequest, "not_member", "the new owner must be a member of the channel")
		return
	}
	err = d.St.WithTx(r.Context(), func(q *db.Queries) error {
		if e := q.TransferChannelOwnership(r.Context(), db.TransferChannelOwnershipParams{OwnerID: target, ID: c.ID}); e != nil {
			return e
		}
		if e := q.SetChannelMemberRoleAny(r.Context(), db.SetChannelMemberRoleAnyParams{ChannelID: c.ID, UserID: target, Role: "owner"}); e != nil {
			return e
		}
		return q.SetChannelMemberRoleAny(r.Context(), db.SetChannelMemberRoleAnyParams{ChannelID: c.ID, UserID: uid, Role: "admin"})
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not transfer ownership")
		return
	}
	d.notify(r.Context(), target, "info", c.Title, "You are now the owner of this channel", "/channels/"+c.ID.String())
	w.WriteHeader(http.StatusNoContent)
}

// handleBanChannelMember removes a member and blocks them from re-joining
// (owner/admin with members permission). Can't ban the owner. Body: {user_id}.
func (d *Deps) handleBanChannelMember(w http.ResponseWriter, r *http.Request) {
	cid, uid, ok := d.channelPermOr403(w, r, "members")
	if !ok {
		return
	}
	target, err := uuid.Parse(chi.URLParam(r, "userId"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "invalid user id")
		return
	}
	m, err := d.St.Q.GetChannelMember(r.Context(), db.GetChannelMemberParams{ChannelID: cid, UserID: target})
	if err == nil && m.Role == "owner" {
		writeErr(w, http.StatusForbidden, "forbidden", "the owner can't be banned")
		return
	}
	// Only decrement the subscriber count if they were actually a member.
	wasMember := err == nil
	err = d.St.WithTx(r.Context(), func(q *db.Queries) error {
		if e := q.BanChannelMember(r.Context(), db.BanChannelMemberParams{ChannelID: cid, UserID: target, BannedBy: &uid}); e != nil {
			return e
		}
		if wasMember {
			if e := q.RemoveChannelMember(r.Context(), db.RemoveChannelMemberParams{ChannelID: cid, UserID: target}); e != nil {
				return e
			}
			if e := q.DecChannelSubscribers(r.Context(), db.DecChannelSubscribersParams{ID: cid, SubscriberCount: 1}); e != nil {
				return e
			}
		}
		return q.DeleteJoinRequest(r.Context(), db.DeleteJoinRequestParams{ChannelID: cid, UserID: target})
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not ban member")
		return
	}
	// PRIVACY: the log target is frozen at write time and later shown to every
	// channel admin, so store the safe name, never the raw display_name.
	name := ""
	if u, e := d.St.Q.GetUserByID(r.Context(), target); e == nil {
		name = safeName(u.DisplayName, u.Username)
	}
	d.logChannelAction(r.Context(), cid, uid, "ban", name)
	w.WriteHeader(http.StatusNoContent)
}

// handleRemoveChannelMember removes a subscriber WITHOUT banning them, so they
// can rejoin later (Telegram "Remove from channel"). {userId} in URL.
func (d *Deps) handleRemoveChannelMember(w http.ResponseWriter, r *http.Request) {
	cid, _, ok := d.channelPermOr403(w, r, "members")
	if !ok {
		return
	}
	target, err := uuid.Parse(chi.URLParam(r, "userId"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "invalid user id")
		return
	}
	m, err := d.St.Q.GetChannelMember(r.Context(), db.GetChannelMemberParams{ChannelID: cid, UserID: target})
	if err != nil {
		w.WriteHeader(http.StatusNoContent) // already not a member
		return
	}
	if m.Role == "owner" {
		writeErr(w, http.StatusForbidden, "forbidden", "the owner can't be removed")
		return
	}
	err = d.St.WithTx(r.Context(), func(q *db.Queries) error {
		if e := q.RemoveChannelMember(r.Context(), db.RemoveChannelMemberParams{ChannelID: cid, UserID: target}); e != nil {
			return e
		}
		if e := q.DecChannelSubscribers(r.Context(), db.DecChannelSubscribersParams{ID: cid, SubscriberCount: 1}); e != nil {
			return e
		}
		return q.DeleteJoinRequest(r.Context(), db.DeleteJoinRequestParams{ChannelID: cid, UserID: target})
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not remove member")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// handleUnbanChannelMember lifts a ban (they can subscribe again). {userId} in URL.
func (d *Deps) handleUnbanChannelMember(w http.ResponseWriter, r *http.Request) {
	cid, _, ok := d.channelPermOr403(w, r, "members")
	if !ok {
		return
	}
	target, err := uuid.Parse(chi.URLParam(r, "userId"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "invalid user id")
		return
	}
	if err := d.St.Q.UnbanChannelMember(r.Context(), db.UnbanChannelMemberParams{ChannelID: cid, UserID: target}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not unban member")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (d *Deps) handleListChannelBans(w http.ResponseWriter, r *http.Request) {
	cid, uid, ok := d.channelPermOr403(w, r, "members")
	if !ok {
		return
	}
	rows, err := d.St.Q.ListChannelBans(r.Context(), cid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load banned list")
		return
	}
	// Contact aliases fetched ONCE for the whole page — never per row.
	contacts := d.contactNames(r.Context(), uid)
	out := make([]map[string]any, 0, len(rows))
	for _, m := range rows {
		// PRIVACY: admin-facing screen, but the SUBJECTS are ordinary users —
		// a banned phone-signup account leaked its number as display_name here.
		out = append(out, map[string]any{
			"id": m.ID, "display_name": viewerName(uid, m.ID, m.DisplayName, m.Username, contacts), "username": m.Username,
			"has_avatar": m.AvatarUrl != nil && *m.AvatarUrl != "", "since": m.CreatedAt,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"banned": out})
}

// ── Join approval ───────────────────────────────────────────────────────────

func (d *Deps) handleListJoinRequests(w http.ResponseWriter, r *http.Request) {
	cid, uid, ok := d.channelPermOr403(w, r, "members")
	if !ok {
		return
	}
	rows, err := d.St.Q.ListJoinRequests(r.Context(), cid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load join requests")
		return
	}
	// Contact aliases fetched ONCE for the whole page — never per row.
	contacts := d.contactNames(r.Context(), uid)
	out := make([]map[string]any, 0, len(rows))
	for _, m := range rows {
		// PRIVACY: anyone can request to join a channel, so this list is a
		// stranger-supplied set of users — their raw display_name (phone number
		// for phone signups) must not reach the reviewing admin.
		out = append(out, map[string]any{
			"id": m.ID, "display_name": viewerName(uid, m.ID, m.DisplayName, m.Username, contacts), "username": m.Username,
			"has_avatar": m.AvatarUrl != nil && *m.AvatarUrl != "", "requested_at": m.CreatedAt,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"requests": out})
}

// handleApproveJoinRequest admits a pending user to the channel. {userId} in URL.
func (d *Deps) handleApproveJoinRequest(w http.ResponseWriter, r *http.Request) {
	cid, actor, ok := d.channelPermOr403(w, r, "members")
	if !ok {
		return
	}
	target, err := uuid.Parse(chi.URLParam(r, "userId"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "invalid user id")
		return
	}
	pending, _ := d.St.Q.HasJoinRequest(r.Context(), db.HasJoinRequestParams{ChannelID: cid, UserID: target})
	if !pending {
		writeErr(w, http.StatusNotFound, "not_found", "no pending request from this user")
		return
	}
	ch, _ := d.St.Q.GetChannel(r.Context(), cid)
	err = d.St.WithTx(r.Context(), func(q *db.Queries) error {
		count, e := q.LockChannelForCount(r.Context(), cid)
		if e != nil {
			return e
		}
		if _, e := q.GetChannelMember(r.Context(), db.GetChannelMemberParams{ChannelID: cid, UserID: target}); e == nil {
			// Already a member — just clear the stale request.
			return q.DeleteJoinRequest(r.Context(), db.DeleteJoinRequestParams{ChannelID: cid, UserID: target})
		}
		if d.MaxChannelMembers > 0 && count >= int64(d.MaxChannelMembers) {
			return errAtCapacity // channel full: keep the request pending (tx rolls back)
		}
		if e := q.DeleteJoinRequest(r.Context(), db.DeleteJoinRequestParams{ChannelID: cid, UserID: target}); e != nil {
			return e
		}
		if e := q.AddChannelMember(r.Context(), db.AddChannelMemberParams{ChannelID: cid, UserID: target, Role: "subscriber"}); e != nil {
			return e
		}
		return q.IncChannelSubscribers(r.Context(), db.IncChannelSubscribersParams{ID: cid, SubscriberCount: 1})
	})
	if err != nil {
		if errors.Is(err, errAtCapacity) {
			writeCapacityErr(w, "channel", d.MaxChannelMembers)
			return
		}
		writeErr(w, http.StatusInternalServerError, "db_error", "could not approve request")
		return
	}
	d.notify(r.Context(), target, "info", ch.Title, "Your request to join was approved", "/channels/"+cid.String())
	// PRIVACY: safe name only — this label is replayed to every channel admin
	// on the Recent Actions screen.
	if u, e := d.St.Q.GetUserByID(r.Context(), target); e == nil {
		d.logChannelAction(r.Context(), cid, actor, "approve", safeName(u.DisplayName, u.Username))
	}
	w.WriteHeader(http.StatusNoContent)
}

// handleRejectJoinRequest declines a pending request. {userId} in URL.
func (d *Deps) handleRejectJoinRequest(w http.ResponseWriter, r *http.Request) {
	cid, actor, ok := d.channelPermOr403(w, r, "members")
	if !ok {
		return
	}
	target, err := uuid.Parse(chi.URLParam(r, "userId"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "invalid user id")
		return
	}
	ch, _ := d.St.Q.GetChannel(r.Context(), cid)
	if err := d.St.Q.DeleteJoinRequest(r.Context(), db.DeleteJoinRequestParams{ChannelID: cid, UserID: target}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not reject request")
		return
	}
	d.notify(r.Context(), target, "info", ch.Title, "Your request to join was declined", "/channels/"+cid.String())
	// PRIVACY: safe name only — this label is replayed to every channel admin
	// on the Recent Actions screen.
	if u, e := d.St.Q.GetUserByID(r.Context(), target); e == nil {
		d.logChannelAction(r.Context(), cid, actor, "reject", safeName(u.DisplayName, u.Username))
	}
	w.WriteHeader(http.StatusNoContent)
}

// handleReportChannel files a report against a whole channel. Body: {reason, details}.
func (d *Deps) handleReportChannel(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	cid, ok := urlID(w, r)
	if !ok {
		return
	}
	if _, err := d.St.Q.GetChannel(r.Context(), cid); err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "channel not found")
		return
	}
	var body struct {
		Reason  string `json:"reason"`
		Details string `json:"details"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if _, err := d.St.Q.CreateUserReport(r.Context(), db.CreateUserReportParams{
		Reporter: uid, TargetChannel: &cid,
		Reason: strings.TrimSpace(body.Reason), Details: strings.TrimSpace(body.Details),
	}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not submit report")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"status": "received"})
}
