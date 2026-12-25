package httpapi

import (
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// commentJSON renders one comment for [viewer]. It takes viewer context on
// purpose: a comment thread on a public channel post is one of the widest
// audiences a name reaches, and author.name used to be the raw display_name —
// i.e. the commenter's phone number, shown to every other reader. [contacts] is
// the viewer's alias map, loaded ONCE per request by the caller (never per
// comment). AuthorID is nil for a deleted account, which viewerName treats as
// "not you, not a contact".
func commentJSON(c db.ListPostCommentsRow, viewer uuid.UUID, contacts map[uuid.UUID]*string) map[string]any {
	var author uuid.UUID
	if c.AuthorID != nil {
		author = *c.AuthorID
	}
	return map[string]any{
		"id":         c.ID,
		"body":       c.Body,
		"created_at": c.CreatedAt,
		"author": map[string]any{
			"id":         c.AuthorID,
			"name":       viewerName(viewer, author, derefStr(c.DisplayName), c.Username, contacts),
			"username":   c.Username,
			"avatar_url": c.AvatarUrl,
		},
	}
}

// handleCreateComment posts a comment on a channel post (any viewer of the channel).
func (d *Deps) handleCreateComment(w http.ResponseWriter, r *http.Request) {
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
	post, err := d.St.Q.GetChannelPostByID(r.Context(), pid)
	if err != nil || post.ChannelID != cid {
		writeErr(w, http.StatusNotFound, "not_found", "post not found")
		return
	}
	// Channel-wide comments switch (existing threads stay readable; new comments
	// are blocked while off). Admins can still comment for moderation. The
	// channel row is hoisted out of the check because the notify below reuses
	// its title as the notification's route.
	ch, chErr := d.St.Q.GetChannel(r.Context(), cid)
	if chErr == nil && !ch.CommentsEnabled && !d.hasChannelPerm(r.Context(), cid, uid, "post") {
		writeErr(w, http.StatusForbidden, "comments_off", "comments are turned off for this channel")
		return
	}
	var body struct {
		Body string `json:"body"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	text := strings.TrimSpace(body.Body)
	if text == "" {
		writeErr(w, http.StatusBadRequest, "invalid_input", "comment cannot be empty")
		return
	}
	c, err := d.St.Q.CreatePostComment(r.Context(), db.CreatePostCommentParams{
		PostID: pid, ChannelID: cid, AuthorID: &uid, Body: text,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not post comment")
		return
	}
	_ = d.St.Q.IncPostCommentCount(r.Context(), db.IncPostCommentCountParams{ID: pid, Delta: 1})
	// Notify the post author of a new comment (offline-pushed).
	if post.AuthorID != nil && *post.AuthorID != uid {
		// Route in the title: "New comment" alone answered none of "on what,
		// where?" — the channel name does. The link goes to the post itself;
		// AppLinkRouter has handled /channels/<id>/posts/<postId> since 1.2.1
		// (the content-aware retention push already sends the same shape).
		title := "New comment"
		if chErr == nil && ch.Title != "" {
			title = "New comment · " + ch.Title
		}
		// PRIVACY: nameOf, not displayNameOf — this body is pushed to a post author
		// who may be a total stranger to the commenter, and the raw display_name is
		// where the phone number lived.
		d.notify(r.Context(), *post.AuthorID, "system", title,
			d.nameOf(r.Context(), uid)+" commented on your post",
			"/channels/"+cid.String()+"/posts/"+pid.String())
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"id": c.ID, "body": c.Body, "created_at": c.CreatedAt,
		"author": map[string]any{"id": uid},
	})
}

func (d *Deps) handleListComments(w http.ResponseWriter, r *http.Request) {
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
	// Opening a post's discussion is a real per-post view (unlike a feed scroll),
	// so this is where channel_posts.view_count is incremented — previously it was
	// declared but never advanced.
	_ = d.St.Q.IncrementPostView(r.Context(), pid)
	rows, err := d.St.Q.ListPostComments(r.Context(), pid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load comments")
		return
	}
	// One alias lookup for the whole thread — commentJSON must not do this per row.
	uid, _ := userID(r)
	contacts := d.contactNames(r.Context(), uid)
	out := make([]map[string]any, 0, len(rows))
	for _, c := range rows {
		out = append(out, commentJSON(c, uid, contacts))
	}
	writeJSON(w, http.StatusOK, map[string]any{"comments": out})
}

// handleDeleteComment removes a comment (its author, or a channel admin/owner).
func (d *Deps) handleDeleteComment(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	cid, ok := urlID(w, r)
	if !ok {
		return
	}
	pid, perr := uuid.Parse(chi.URLParam(r, "postId"))
	commentID, cerr := uuid.Parse(chi.URLParam(r, "commentId"))
	if perr != nil || cerr != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "invalid id")
		return
	}
	c, err := d.St.Q.GetPostComment(r.Context(), commentID)
	if err != nil || c.ChannelID != cid {
		writeErr(w, http.StatusNotFound, "not_found", "comment not found")
		return
	}
	isAuthor := c.AuthorID != nil && *c.AuthorID == uid
	if !isAuthor {
		m, e := d.St.Q.GetChannelMember(r.Context(), db.GetChannelMemberParams{ChannelID: cid, UserID: uid})
		if e != nil || (m.Role != "owner" && m.Role != "admin") {
			writeErr(w, http.StatusForbidden, "forbidden", "can't delete this comment")
			return
		}
	}
	if err := d.St.Q.DeletePostComment(r.Context(), commentID); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not delete comment")
		return
	}
	_ = d.St.Q.IncPostCommentCount(r.Context(), db.IncPostCommentCountParams{ID: pid, Delta: -1})
	w.WriteHeader(http.StatusNoContent)
}
