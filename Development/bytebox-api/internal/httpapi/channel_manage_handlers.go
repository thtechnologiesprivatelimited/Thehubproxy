package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// channelHandleRe matches a valid public channel handle: 5–32 chars, lowercase
// letters, digits and underscores (Telegram-style username rules).
var channelHandleRe = regexp.MustCompile(`^[a-z0-9_]{5,32}$`)

// handleChannelStats returns headline numbers (subscribers, posts, views,
// shares, comments) plus the top posts, for the channel Statistics screen.
// Admin/owner only.
func (d *Deps) handleChannelStats(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	cid, ok := urlID(w, r)
	if !ok {
		return
	}
	if !d.isChannelAdmin(r.Context(), cid, uid) {
		writeErr(w, http.StatusForbidden, "forbidden", "only admins can view statistics")
		return
	}
	s, err := d.St.Q.ChannelStats(r.Context(), cid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load statistics")
		return
	}
	top, _ := d.St.Q.ChannelTopPosts(r.Context(), cid)
	posts := make([]map[string]any, 0, len(top))
	for _, p := range top {
		posts = append(posts, map[string]any{
			"id": p.ID, "body": p.Body, "kind": p.Kind,
			"views": p.ViewCount, "shares": p.ShareCount, "comments": p.CommentCount, "created_at": p.CreatedAt,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"subscribers": s.Subscribers,
		"posts":       s.Posts,
		"views":       s.Views,
		"shares":      s.Shares,
		"comments":    s.Comments,
		"top_posts":   posts,
	})
}

// handleChannelAdminLog returns the channel's recent admin actions (Recent
// Actions screen). Admin/owner only.
func (d *Deps) handleChannelAdminLog(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	cid, ok := urlID(w, r)
	if !ok {
		return
	}
	if !d.isChannelAdmin(r.Context(), cid, uid) {
		writeErr(w, http.StatusForbidden, "forbidden", "only admins can view recent actions")
		return
	}
	rows, err := d.St.Q.ListChannelAdminLog(r.Context(), cid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load recent actions")
		return
	}
	out := make([]map[string]any, 0, len(rows))
	for _, l := range rows {
		out = append(out, map[string]any{
			"id": l.ID, "action": l.Action, "target": l.Target,
			"actor_id": l.ActorID, "actor_name": l.ActorName, "created_at": l.CreatedAt,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"actions": out})
}

// normalizeChannelHandle lowercases, strips a leading @, and validates the
// handle. Returns the cleaned handle and whether it is well-formed.
func normalizeChannelHandle(raw string) (string, bool) {
	h := strings.ToLower(strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(raw), "@")))
	return h, channelHandleRe.MatchString(h)
}

// channelAdminOr403 confirms the caller owns or administers the channel in the
// URL {id}, returning the channel id + caller id.
func (d *Deps) channelAdminOr403(w http.ResponseWriter, r *http.Request) (uuid.UUID, uuid.UUID, bool) {
	uid, _ := userID(r)
	cid, ok := urlID(w, r)
	if !ok {
		return uuid.Nil, uuid.Nil, false
	}
	m, err := d.St.Q.GetChannelMember(r.Context(), db.GetChannelMemberParams{ChannelID: cid, UserID: uid})
	if err != nil || (m.Role != "owner" && m.Role != "admin") {
		writeErr(w, http.StatusForbidden, "forbidden", "only the channel owner or admins can do that")
		return uuid.Nil, uuid.Nil, false
	}
	return cid, uid, true
}

// handleDeleteChannel lets a channel owner delete it for everyone (posts,
// members, comments, invites, scheduled posts all cascade). Owner-only — admins
// can manage but not delete.
func (d *Deps) handleDeleteChannel(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	cid, ok := urlID(w, r)
	if !ok {
		return
	}
	m, err := d.St.Q.GetChannelMember(r.Context(), db.GetChannelMemberParams{ChannelID: cid, UserID: uid})
	if err != nil || m.Role != "owner" {
		writeErr(w, http.StatusForbidden, "forbidden", "only the channel owner can delete it")
		return
	}
	if err := d.St.Q.DeleteChannel(r.Context(), cid); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not delete channel")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// canViewChannel reports whether the caller may read a channel (public, or a member).
func (d *Deps) canViewChannel(r *http.Request, cid uuid.UUID) bool {
	uid, _ := userID(r)
	c, err := d.St.Q.GetChannel(r.Context(), cid)
	if err != nil {
		return false
	}
	if c.Visibility == "public" {
		return true
	}
	_, err = d.St.Q.GetChannelMember(r.Context(), db.GetChannelMemberParams{ChannelID: cid, UserID: uid})
	return err == nil
}

func (d *Deps) handlePinChannelPost(w http.ResponseWriter, r *http.Request) {
	d.setPostPinned(w, r, true)
}
func (d *Deps) handleUnpinChannelPost(w http.ResponseWriter, r *http.Request) {
	d.setPostPinned(w, r, false)
}
func (d *Deps) setPostPinned(w http.ResponseWriter, r *http.Request, pinned bool) {
	cid, _, ok := d.channelAdminOr403(w, r)
	if !ok {
		return
	}
	pid, err := uuid.Parse(chi.URLParam(r, "postId"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "invalid post id")
		return
	}
	if err := d.St.Q.SetChannelPostPinned(r.Context(), db.SetChannelPostPinnedParams{ID: pid, ChannelID: cid, Pinned: pinned}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not update post")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// handleDeleteChannelPost removes a post from a channel (owner/admins only).
func (d *Deps) handleDeleteChannelPost(w http.ResponseWriter, r *http.Request) {
	cid, uid, ok := d.channelAdminOr403(w, r)
	if !ok {
		return
	}
	pid, err := uuid.Parse(chi.URLParam(r, "postId"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "invalid post id")
		return
	}
	// Capture a label for the Recent Actions log before the row is gone.
	var excerpt string
	if p, e := d.St.Q.GetChannelPostByID(r.Context(), pid); e == nil {
		excerpt = p.Body
	}
	if err := d.St.Q.DeleteChannelPost(r.Context(), db.DeleteChannelPostParams{ID: pid, ChannelID: cid}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not delete post")
		return
	}
	d.logChannelAction(r.Context(), cid, uid, "delete_post", excerpt)
	w.WriteHeader(http.StatusNoContent)
}

// handleEditChannelPost edits a post's text (owner/admins), allowed only within
// 15 minutes of posting (enforced in the query).
func (d *Deps) handleEditChannelPost(w http.ResponseWriter, r *http.Request) {
	cid, _, ok := d.channelAdminOr403(w, r)
	if !ok {
		return
	}
	pid, err := uuid.Parse(chi.URLParam(r, "postId"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "invalid post id")
		return
	}
	var body struct {
		Body string `json:"body"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	n, err := d.St.Q.EditChannelPost(r.Context(), db.EditChannelPostParams{ID: pid, ChannelID: cid, Body: strings.TrimSpace(body.Body)})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not edit post")
		return
	}
	if n == 0 {
		writeErr(w, http.StatusForbidden, "edit_window", "posts can only be edited within 15 minutes of posting")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// handleShareChannelPost bumps a post's share counter (analytics) for any viewer.
func (d *Deps) handleShareChannelPost(w http.ResponseWriter, r *http.Request) {
	cid, ok := urlID(w, r)
	if !ok {
		return
	}
	if !d.canViewChannel(r, cid) {
		writeErr(w, http.StatusForbidden, "forbidden", "no access to this channel")
		return
	}
	// Restrict Saving Content: subscribers can't forward/share; admins exempt.
	if ch, e := d.St.Q.GetChannel(r.Context(), cid); e == nil && ch.RestrictSharing {
		uid, _ := userID(r)
		if !d.isChannelAdmin(r.Context(), cid, uid) {
			writeErr(w, http.StatusForbidden, "sharing_disabled", "sharing is disabled in this channel")
			return
		}
	}
	pid, err := uuid.Parse(chi.URLParam(r, "postId"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "invalid post id")
		return
	}
	n, err := d.St.Q.IncChannelPostShares(r.Context(), pid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not record share")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"shares": n})
}

// handleSearchChannelPosts searches a channel's posts by body.
func (d *Deps) handleSearchChannelPosts(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	cid, ok := urlID(w, r)
	if !ok {
		return
	}
	if !d.canViewChannel(r, cid) {
		writeErr(w, http.StatusForbidden, "forbidden", "no access to this channel")
		return
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if len(q) < 2 {
		writeErr(w, http.StatusBadRequest, "invalid_input", "enter at least 2 characters")
		return
	}
	rows, err := d.St.Q.SearchChannelPosts(r.Context(), db.SearchChannelPostsParams{ChannelID: cid, Q: "%" + q + "%"})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not search posts")
		return
	}
	out := make([]map[string]any, 0, len(rows))
	for _, p := range rows {
		out = append(out, d.channelPostJSONFull(r.Context(), uid, p))
	}
	writeJSON(w, http.StatusOK, map[string]any{"posts": out})
}

// handleVoteChannelPoll records the caller's vote on a poll post and returns the
// updated tally. Any channel viewer may vote (one vote per user; re-vote moves it).
func (d *Deps) handleVoteChannelPoll(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	cid, ok := urlID(w, r)
	if !ok {
		return
	}
	if !d.canViewChannel(r, cid) {
		writeErr(w, http.StatusForbidden, "forbidden", "no access to this channel")
		return
	}
	pid, err := uuid.Parse(chi.URLParam(r, "postId"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "invalid post id")
		return
	}
	var body struct {
		Option int32 `json:"option"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if err := d.St.Q.VoteChannelPoll(r.Context(), db.VoteChannelPollParams{PostID: pid, UserID: uid, OptionIndex: body.Option}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not record vote")
		return
	}
	writeJSON(w, http.StatusOK, d.pollState(r.Context(), pid, uid))
}

// handleUnsubscribeChannel lets a member leave a channel (Telegram "Leave
// Channel"). The owner can't leave — they delete the channel instead.
func (d *Deps) handleUnsubscribeChannel(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	mem, err := d.St.Q.GetChannelMember(r.Context(), db.GetChannelMemberParams{ChannelID: id, UserID: uid})
	if err != nil {
		w.WriteHeader(http.StatusNoContent) // not a member — idempotent
		return
	}
	if mem.Role == "owner" {
		writeErr(w, http.StatusBadRequest, "owner_cannot_leave", "the owner can't leave — delete the channel instead")
		return
	}
	_ = d.St.Q.RemoveChannelMember(r.Context(), db.RemoveChannelMemberParams{ChannelID: id, UserID: uid})
	_ = d.St.Q.IncChannelSubscribers(r.Context(), db.IncChannelSubscribersParams{ID: id, SubscriberCount: -1})
	w.WriteHeader(http.StatusNoContent)
}

// handleListChannelMembers returns the channel's members with roles for the
// Administrators screen. Any viewer (public channel or member) may read it.
func (d *Deps) handleListChannelMembers(w http.ResponseWriter, r *http.Request) {
	cid, ok := urlID(w, r)
	if !ok {
		return
	}
	if !d.canViewChannel(r, cid) {
		writeErr(w, http.StatusForbidden, "forbidden", "no access to this channel")
		return
	}
	rows, err := d.St.Q.ListChannelMembers(r.Context(), cid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load members")
		return
	}
	out := make([]map[string]any, 0, len(rows))
	for _, m := range rows {
		row := map[string]any{
			"id":           m.ID,
			"display_name": m.DisplayName,
			"username":     m.Username,
			"has_avatar":   m.AvatarUrl != nil && *m.AvatarUrl != "",
			"role":         m.Role,
		}
		if len(m.Perms) > 0 {
			row["perms"] = json.RawMessage(m.Perms)
		}
		out = append(out, row)
	}
	writeJSON(w, http.StatusOK, map[string]any{"members": out})
}

// handleSetChannelMemberRole promotes/demotes a member (owner only; can't touch owner).
func (d *Deps) handleSetChannelMemberRole(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	cid, ok := urlID(w, r)
	if !ok {
		return
	}
	c, err := d.St.Q.GetChannel(r.Context(), cid)
	if err != nil || c.OwnerID != uid {
		writeErr(w, http.StatusForbidden, "forbidden", "only the channel owner can change roles")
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
	if body.Role != "admin" && body.Role != "subscriber" {
		writeErr(w, http.StatusBadRequest, "invalid_input", "role must be admin or subscriber")
		return
	}
	if err := d.St.Q.SetChannelMemberRole(r.Context(), db.SetChannelMemberRoleParams{ChannelID: cid, UserID: target, Role: body.Role}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not update role")
		return
	}
	name := ""
	if u, e := d.St.Q.GetUserByID(r.Context(), target); e == nil {
		name = u.DisplayName
	}
	d.logChannelAction(r.Context(), cid, uid, map[string]string{"admin": "promote", "subscriber": "demote"}[body.Role], name)
	w.WriteHeader(http.StatusNoContent)
}

// handleCreateChannelInvite mints a shareable invite link (invite permission).
func (d *Deps) handleCreateChannelInvite(w http.ResponseWriter, r *http.Request) {
	cid, uid, ok := d.channelPermOr403(w, r, "invite")
	if !ok {
		return
	}
	var body struct {
		MaxUses int32 `json:"max_uses"`
	}
	_ = readJSON(w, r, &body)
	inv, err := d.St.Q.CreateChannelInvite(r.Context(), db.CreateChannelInviteParams{
		ChannelID: cid, Token: randomToken(12), CreatedBy: &uid, MaxUses: body.MaxUses,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not create invite")
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"token": inv.Token,
		"url":   "https://byteboxapp.com/c/" + inv.Token,
	})
}

// handleRevokeChannelInvite revokes an invite link and mints a fresh one
// (admins only). The old token stops resolving. Body: {token}.
func (d *Deps) handleRevokeChannelInvite(w http.ResponseWriter, r *http.Request) {
	cid, uid, ok := d.channelAdminOr403(w, r)
	if !ok {
		return
	}
	var body struct {
		Token string `json:"token"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if t := strings.TrimSpace(body.Token); t != "" {
		_ = d.St.Q.DeleteChannelInvite(r.Context(), db.DeleteChannelInviteParams{ChannelID: cid, Token: t})
	}
	inv, err := d.St.Q.CreateChannelInvite(r.Context(), db.CreateChannelInviteParams{
		ChannelID: cid, Token: randomToken(12), CreatedBy: &uid, MaxUses: 0,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not revoke invite")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"token": inv.Token,
		"url":   "https://byteboxapp.com/c/" + inv.Token,
	})
}

// handleJoinChannelByInvite joins a channel using an invite token.
func (d *Deps) handleJoinChannelByInvite(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	var body struct {
		Token string `json:"token"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	inv, err := d.St.Q.GetChannelInviteByToken(r.Context(), strings.TrimSpace(body.Token))
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "invalid invite link")
		return
	}
	if inv.MaxUses > 0 && inv.Uses >= inv.MaxUses {
		writeErr(w, http.StatusGone, "expired", "this invite link has been used up")
		return
	}
	if banned, _ := d.St.Q.IsChannelBanned(r.Context(), db.IsChannelBannedParams{ChannelID: inv.ChannelID, UserID: uid}); banned {
		writeErr(w, http.StatusForbidden, "banned", "you can't join this channel")
		return
	}
	c, err := d.St.Q.GetChannel(r.Context(), inv.ChannelID)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "channel not found")
		return
	}
	// Already a member → no-op (don't burn an invite use).
	if _, e := d.St.Q.GetChannelMember(r.Context(), db.GetChannelMemberParams{ChannelID: inv.ChannelID, UserID: uid}); e == nil {
		writeJSON(w, http.StatusOK, channelJSON(c))
		return
	}
	// Approval-gated channels queue a join request even for invite-link joiners
	// (mirrors handleSubscribeChannel). The invite use is burned on approval,
	// not on request, so a pending request doesn't consume a limited-use link.
	if c.JoinApproval {
		_ = d.St.Q.AddJoinRequest(r.Context(), db.AddJoinRequestParams{ChannelID: inv.ChannelID, UserID: uid})
		d.notify(r.Context(), c.OwnerID, "info", c.Title, "Someone requested to join your channel", "/channels/"+inv.ChannelID.String())
		writeJSON(w, http.StatusAccepted, map[string]any{"status": "requested"})
		return
	}
	// Join (capacity-gated, race-safe); only a fresh join burns an invite use.
	added, err := d.joinChannelLimited(r.Context(), inv.ChannelID, uid, "subscriber")
	if err != nil {
		if errors.Is(err, errAtCapacity) {
			writeCapacityErr(w, "channel", d.MaxChannelMembers)
			return
		}
		writeErr(w, http.StatusInternalServerError, "db_error", "could not join channel")
		return
	}
	if added {
		_ = d.St.Q.IncChannelInviteUses(r.Context(), inv.ID)
	}
	writeJSON(w, http.StatusOK, channelJSON(c))
}

// handleSetChannelMute toggles the caller's push-notification mute for a channel
// (Telegram-style "manage notifications"). Members only. Body: {muted}.
func (d *Deps) handleSetChannelMute(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	cid, ok := urlID(w, r)
	if !ok {
		return
	}
	if _, e := d.St.Q.GetChannelMember(r.Context(), db.GetChannelMemberParams{ChannelID: cid, UserID: uid}); e != nil {
		writeErr(w, http.StatusForbidden, "forbidden", "join the channel to manage its notifications")
		return
	}
	var body struct {
		Muted bool `json:"muted"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if err := d.St.Q.SetChannelMemberMuted(r.Context(), db.SetChannelMemberMutedParams{ChannelID: cid, UserID: uid, Muted: body.Muted}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not update notifications")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// handleSetChannelArchived archives/unarchives a channel for the caller (moves
// it in/out of "Archived Channels"). Members only. Body: {archived}.
func (d *Deps) handleSetChannelArchived(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	cid, ok := urlID(w, r)
	if !ok {
		return
	}
	if _, e := d.St.Q.GetChannelMember(r.Context(), db.GetChannelMemberParams{ChannelID: cid, UserID: uid}); e != nil {
		writeErr(w, http.StatusForbidden, "forbidden", "join the channel to archive it")
		return
	}
	var body struct {
		Archived bool `json:"archived"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if err := d.St.Q.SetChannelArchived(r.Context(), db.SetChannelArchivedParams{ChannelID: cid, UserID: uid, Archived: body.Archived}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not archive channel")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// handleCheckChannelHandle reports whether a public handle is free (live
// availability check while typing on the channel-type screen). ?handle=foo.
func (d *Deps) handleCheckChannelHandle(w http.ResponseWriter, r *http.Request) {
	h, ok := normalizeChannelHandle(r.URL.Query().Get("handle"))
	if !ok {
		writeJSON(w, http.StatusOK, map[string]any{
			"available": false,
			"handle":    h,
			"reason":    "Links must be 5–32 characters, using a–z, 0–9 and underscores.",
		})
		return
	}
	if _, err := d.St.Q.GetChannelByHandle(r.Context(), h); err == nil {
		writeJSON(w, http.StatusOK, map[string]any{"available": false, "handle": h, "reason": "This link is already taken."})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"available": true, "handle": h})
}

// handleUpdateChannel sets a channel's type (public/private) and public handle.
// Owner/admin only. Used by the create-early flow's channel-settings screen and
// for later edits. Body: {visibility, handle?}.
func (d *Deps) handleUpdateChannel(w http.ResponseWriter, r *http.Request) {
	cid, _, ok := d.channelAdminOr403(w, r)
	if !ok {
		return
	}
	var body struct {
		Title             *string `json:"title"`
		About             *string `json:"about"`
		Visibility        string  `json:"visibility"`
		Handle            string  `json:"handle"`
		AutoDeleteSeconds *int32  `json:"auto_delete_seconds"`
	}
	if !readJSON(w, r, &body) {
		return
	}

	ch, gerr := d.St.Q.GetChannel(r.Context(), cid)
	if gerr != nil {
		writeErr(w, http.StatusNotFound, "not_found", "channel not found")
		return
	}

	// Auto-delete window (0 = off; capped at 1 year).
	if body.AutoDeleteSeconds != nil {
		secs := *body.AutoDeleteSeconds
		if secs < 0 {
			secs = 0
		}
		if secs > 31536000 {
			secs = 31536000
		}
		var err error
		ch, err = d.St.Q.SetChannelAutoDelete(r.Context(), db.SetChannelAutoDeleteParams{ID: cid, AutoDeleteSeconds: secs})
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "db_error", "could not update auto-delete")
			return
		}
	}

	// Rename / re-describe (edit screen). Title, if present, can't be blank.
	if body.Title != nil || body.About != nil {
		var title *string
		if body.Title != nil {
			t := strings.TrimSpace(*body.Title)
			if t == "" {
				writeErr(w, http.StatusBadRequest, "invalid_input", "channel name can't be empty")
				return
			}
			title = &t
		}
		var about *string
		if body.About != nil {
			a := strings.TrimSpace(*body.About)
			about = &a
		}
		var err error
		ch, err = d.St.Q.UpdateChannelInfo(r.Context(), db.UpdateChannelInfoParams{Title: title, About: about, ID: cid})
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "db_error", "could not update channel")
			return
		}
	}

	// Type/handle change (create-early flow's settings screen). Optional.
	if body.Visibility != "" {
		vis := body.Visibility
		if vis != "public" && vis != "private" {
			writeErr(w, http.StatusBadRequest, "invalid_input", "visibility must be public or private")
			return
		}
		var handle *string
		if vis == "public" {
			h, valid := normalizeChannelHandle(body.Handle)
			if !valid {
				writeErr(w, http.StatusBadRequest, "invalid_handle", "public channels need a valid link (5–32 chars: a–z, 0–9, _)")
				return
			}
			handle = &h
		}
		var err error
		ch, err = d.St.Q.UpdateChannelType(r.Context(), db.UpdateChannelTypeParams{Visibility: vis, Handle: handle, ID: cid})
		if err != nil {
			writeErr(w, http.StatusConflict, "handle_taken", "could not update channel (link may be taken)")
			return
		}
		// Join approval is a private-channel feature only. Switching to public
		// clears it so a public channel never gates joins behind approval.
		if vis == "public" && ch.JoinApproval {
			no := false
			if updated, e := d.St.Q.SetChannelFlags(r.Context(), db.SetChannelFlagsParams{ID: cid, JoinApproval: &no}); e == nil {
				ch = updated
			}
		}
	}

	writeJSON(w, http.StatusOK, channelJSON(ch))
}

// handleAddChannelMembers directly adds subscribers to a channel (owner/admin
// only), Telegram-style. Body: {user_ids: [...]}. Idempotent per user; each new
// subscriber bumps the count and gets a durable notification.
func (d *Deps) handleAddChannelMembers(w http.ResponseWriter, r *http.Request) {
	cid, adder, ok := d.channelPermOr403(w, r, "members")
	if !ok {
		return
	}
	var body struct {
		UserIDs []string `json:"user_ids"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	ch, err := d.St.Q.GetChannel(r.Context(), cid)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "channel not found")
		return
	}
	added := 0
	full := false
	for _, raw := range body.UserIDs {
		target, perr := uuid.Parse(strings.TrimSpace(raw))
		if perr != nil {
			continue
		}
		if _, e := d.St.Q.GetUserByID(r.Context(), target); e != nil {
			continue // skip unknown users
		}
		didAdd, e := d.joinChannelLimited(r.Context(), cid, target, "subscriber")
		if errors.Is(e, errAtCapacity) {
			full = true
			break // channel is full — stop admitting
		}
		if e != nil {
			continue
		}
		if didAdd {
			if target != adder {
				d.notify(r.Context(), target, "info", ch.Title, "You were added to this channel", "/channels/"+cid.String())
			}
			added++
		}
	}
	fresh, err := d.St.Q.GetChannel(r.Context(), cid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load channel")
		return
	}
	out := channelJSON(fresh)
	out["added"] = added
	if full {
		out["full"] = true
	}
	writeJSON(w, http.StatusOK, out)
}
