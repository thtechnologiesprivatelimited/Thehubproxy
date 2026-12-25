package httpapi

import (
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

func commentJSON(c db.ListPostCommentsRow) map[string]any {
	return map[string]any{
		"id":         c.ID,
		"body":       c.Body,
		"created_at": c.CreatedAt,
		"author": map[string]any{
			"id":         c.AuthorID,
			"name":       c.DisplayName,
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
	// are blocked while off). Admins can still comment for moderation.
	if ch, e := d.St.Q.GetChannel(r.Context(), cid); e == nil && !ch.CommentsEnabled && !d.hasChannelPerm(r.Context(), cid, uid, "post") {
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
		d.notify(r.Context(), *post.AuthorID, "system", "New comment", d.displayNameOf(r.Context(), uid)+" commented on your post", "/channels/"+cid.String())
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
	out := make([]map[string]any, 0, len(rows))
	for _, c := range rows {
		out = append(out, commentJSON(c))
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
