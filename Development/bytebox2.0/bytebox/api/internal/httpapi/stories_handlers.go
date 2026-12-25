package httpapi

import (
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// handleCreateStory posts an ephemeral story (photo/video) from an owned file.
// Body: {file_id, caption, audience, channel_id?, conversation_id?}.
// Auto-expires after 24h.
//
// Three surfaces, each with its own authorization and its own legal audiences:
//
//	user     — audience 'contacts' (default) or 'public'
//	channel  — admins only; 'members' (inside only) or 'public' (outside too)
//	group    — members only; always 'members', never outward
//
// The schema enforces the surface/audience pairing too; these checks exist to
// return a useful 400 rather than a constraint violation.
func (d *Deps) handleCreateStory(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	var body struct {
		FileID         string `json:"file_id"`
		Caption        string `json:"caption"`
		Audience       string `json:"audience"`
		ChannelID      string `json:"channel_id"`
		ConversationID string `json:"conversation_id"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	fid, err := uuid.Parse(body.FileID)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "a file is required")
		return
	}
	if body.ChannelID != "" && body.ConversationID != "" {
		writeErr(w, http.StatusBadRequest, "invalid_target", "a story belongs to one place: a channel or a group, not both")
		return
	}

	// Resolve the surface and check the caller may post to it.
	var channelID, conversationID *uuid.UUID
	audience := body.Audience
	switch {
	case body.ChannelID != "":
		cid, e := uuid.Parse(body.ChannelID)
		if e != nil {
			writeErr(w, http.StatusBadRequest, "invalid_id", "invalid channel")
			return
		}
		if !d.isChannelAdmin(r.Context(), cid, uid) {
			writeErr(w, http.StatusForbidden, "forbidden", "only channel admins can post a channel story")
			return
		}
		if audience == "" {
			audience = "members"
		}
		if audience != "members" && audience != "public" {
			writeErr(w, http.StatusBadRequest, "invalid_audience", "a channel story is shown to members or publicly")
			return
		}
		// A private channel has no outward audience to publish to. Refusing here
		// is honest: story_visible_to() would silently withhold it anyway, and
		// the poster would believe it had gone out.
		if audience == "public" {
			ch, e := d.St.Q.GetChannel(r.Context(), cid)
			if e != nil {
				writeErr(w, http.StatusNotFound, "not_found", "channel not found")
				return
			}
			if ch.Visibility != "public" {
				writeErr(w, http.StatusBadRequest, "channel_private", "a private channel's story can only be shown to its members")
				return
			}
		}
		channelID = &cid
	case body.ConversationID != "":
		cid, e := uuid.Parse(body.ConversationID)
		if e != nil {
			writeErr(w, http.StatusBadRequest, "invalid_id", "invalid group")
			return
		}
		if _, e := d.St.Q.GetConversationMember(r.Context(), db.GetConversationMemberParams{ConversationID: cid, UserID: uid}); e != nil {
			writeErr(w, http.StatusForbidden, "forbidden", "not a member of this group")
			return
		}
		// Group content never leaves the group, so there is nothing to choose.
		if audience != "" && audience != "members" {
			writeErr(w, http.StatusBadRequest, "invalid_audience", "a group story is only shown inside the group")
			return
		}
		audience = "members"
		conversationID = &cid
	default:
		if audience == "" {
			audience = "contacts"
		}
		if audience != "contacts" && audience != "public" {
			writeErr(w, http.StatusBadRequest, "invalid_audience", "a story is shown to your contacts or publicly")
			return
		}
	}

	f, err := d.St.Q.GetFile(r.Context(), db.GetFileParams{ID: fid, OwnerID: uid})
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "file not found")
		return
	}
	kind := "image"
	if f.Kind == "video" {
		kind = "video"
	}
	s, err := d.St.Q.CreateStory(r.Context(), db.CreateStoryParams{
		AuthorID: uid, FileID: &fid, Kind: kind, Caption: body.Caption,
		Audience: audience, ChannelID: channelID, ConversationID: conversationID,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not post story")
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"id": s.ID, "kind": s.Kind, "caption": s.Caption, "created_at": s.CreatedAt, "expires_at": s.ExpiresAt,
		"audience": s.Audience, "channel_id": s.ChannelID, "conversation_id": s.ConversationID,
	})
}

// handleListStories returns active stories from the caller's contacts (and the
// caller's own), grouped by author, oldest-first within each author.
func (d *Deps) handleListStories(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	rows, err := d.St.Q.ListVisibleStories(r.Context(), uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load stories")
		return
	}
	// PRIVACY: author_name was the raw display_name, i.e. the author's phone
	// number for anyone who merely shares a conversation with them (stories are
	// visible to chat partners, not just saved contacts). Aliases are loaded
	// ONCE here, never inside the loop. Do not revert to s.AuthorName.
	contacts := d.contactNames(r.Context(), uid)
	// Group by ring, preserving order; "self" floats to the front client-side.
	// A channel story rings under the CHANNEL, not the admin who posted it —
	// subscribers know the channel, and surfacing the individual admin's name
	// would leak who runs it. Everything else rings under its author.
	order := make([]uuid.UUID, 0)
	groups := make(map[uuid.UUID]map[string]any)
	for _, s := range rows {
		// A story rings under the SURFACE it was posted to, not its author: a
		// channel's stories belong to the channel, and a group's to the group.
		// Keying group stories by author instead put them on a DM row with that
		// person — or nowhere at all, if no such chat existed.
		key := s.AuthorID
		if s.ChannelID != nil {
			key = *s.ChannelID
		} else if s.ConversationID != nil {
			key = *s.ConversationID
		}
		g, ok := groups[key]
		if !ok {
			g = map[string]any{
				"author_id":   s.AuthorID,
				"author_name": viewerName(uid, s.AuthorID, s.AuthorName, s.AuthorUsername, contacts),
				"has_avatar":  s.AuthorHasAvatar,
				// Only a PERSONAL story of mine is "self". A group story I posted
				// belongs to the group, and the chat list hides self rings — so
				// flagging it self made my own group stories vanish, the same class
				// of bug as filtering channel rings out of the list entirely.
				"is_self":  s.AuthorID == uid && s.ChannelID == nil && s.ConversationID == nil,
				"all_seen": true,
				"items":    []map[string]any{},
			}
			if s.ConversationID != nil {
				// The client rings the group row by this id.
				g["conversation_id"] = *s.ConversationID
				g["is_group"] = true
			}
			if s.ChannelID != nil {
				g["channel_id"] = *s.ChannelID
				g["is_channel"] = true
				// The ring wears the CHANNEL's avatar, not the posting admin's —
				// the admin's identity is not what subscribers recognise, and
				// showing it would leak who runs the channel.
				g["has_avatar"] = s.ChannelHasAvatar
				if s.ChannelTitle != nil {
					g["author_name"] = *s.ChannelTitle
				}
			}
			groups[key] = g
			order = append(order, key)
		}
		if !s.Seen {
			g["all_seen"] = false
		}
		g["items"] = append(g["items"].([]map[string]any), map[string]any{
			"id": s.ID, "kind": s.Kind, "caption": s.Caption, "created_at": s.CreatedAt, "seen": s.Seen,
			"audience": s.Audience, "conversation_id": s.ConversationID,
			// Authority on who may delete belongs here, not in the client. A
			// channel story is authored by an admin but rings under the channel,
			// so "is this my ring?" is the wrong question — DeleteStory is scoped
			// to author_id, and this reports exactly that.
			"can_delete": s.AuthorID == uid,
		})
	}
	out := make([]map[string]any, 0, len(order))
	for _, id := range order {
		out = append(out, groups[id])
	}
	writeJSON(w, http.StatusOK, map[string]any{"stories": out})
}

// handleStoryMedia streams a story's photo/video to anyone who may see it
// (the author or a contact of the author). Reuses serveFileByID (which also
// supports ?resolve=1 direct-from-R2).
func (d *Deps) handleStoryMedia(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	sid, ok := urlID(w, r)
	if !ok {
		return
	}
	if vis, _ := d.St.Q.StoryVisibleTo(r.Context(), db.StoryVisibleToParams{ID: sid, Viewer: uid}); !vis {
		writeErr(w, http.StatusForbidden, "forbidden", "no access to this story")
		return
	}
	s, err := d.St.Q.GetStory(r.Context(), sid)
	if err != nil || s.FileID == nil {
		writeErr(w, http.StatusNotFound, "not_found", "story not found")
		return
	}
	d.serveFileByID(w, r, *s.FileID)
}

// handleViewStory records that the caller saw a story.
func (d *Deps) handleViewStory(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	sid, ok := urlID(w, r)
	if !ok {
		return
	}
	if vis, _ := d.St.Q.StoryVisibleTo(r.Context(), db.StoryVisibleToParams{ID: sid, Viewer: uid}); !vis {
		writeErr(w, http.StatusForbidden, "forbidden", "no access to this story")
		return
	}
	_ = d.St.Q.AddStoryView(r.Context(), db.AddStoryViewParams{StoryID: sid, ViewerID: uid})
	w.WriteHeader(http.StatusNoContent)
}

// handleDeleteStory removes the caller's own story.
func (d *Deps) handleDeleteStory(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	sid, ok := urlID(w, r)
	if !ok {
		return
	}
	if err := d.St.Q.DeleteStory(r.Context(), db.DeleteStoryParams{ID: sid, AuthorID: uid}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not delete story")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// handleStoryViewers lists who viewed the caller's story (author only).
func (d *Deps) handleStoryViewers(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	sid, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "invalid id")
		return
	}
	s, err := d.St.Q.GetStory(r.Context(), sid)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "story not found")
		return
	}
	if s.AuthorID != uid {
		writeErr(w, http.StatusForbidden, "forbidden", "only the author can see viewers")
		return
	}
	rows, _ := d.St.Q.ListStoryViewers(r.Context(), sid)
	// PRIVACY: author-only endpoint, but the VIEWERS are ordinary users — a
	// story author must not harvest the phone number of everyone who watched.
	// Alias map loaded once, outside the loop. Do not revert to v.DisplayName.
	contacts := d.contactNames(r.Context(), uid)
	viewers := make([]map[string]any, 0, len(rows))
	for _, v := range rows {
		viewers = append(viewers, map[string]any{
			"id":           v.ID,
			"display_name": viewerName(uid, v.ID, v.DisplayName, v.Username, contacts),
			"has_avatar":   v.HasAvatar,
			"viewed_at":    v.ViewedAt,
		})
	}
	count, _ := d.St.Q.StoryViewCount(r.Context(), sid)
	writeJSON(w, http.StatusOK, map[string]any{"count": count, "viewers": viewers})
}
