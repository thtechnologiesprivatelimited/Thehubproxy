package httpapi

import (
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// handleCreateStory posts an ephemeral story (photo/video) from an owned file.
// Body: {file_id, caption}. Auto-expires after 24h.
func (d *Deps) handleCreateStory(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	var body struct {
		FileID  string `json:"file_id"`
		Caption string `json:"caption"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	fid, err := uuid.Parse(body.FileID)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "a file is required")
		return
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
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not post story")
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"id": s.ID, "kind": s.Kind, "caption": s.Caption, "created_at": s.CreatedAt, "expires_at": s.ExpiresAt,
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
	// Group by author, preserving order; "self" floats to the front client-side.
	order := make([]uuid.UUID, 0)
	groups := make(map[uuid.UUID]map[string]any)
	for _, s := range rows {
		g, ok := groups[s.AuthorID]
		if !ok {
			g = map[string]any{
				"author_id":   s.AuthorID,
				"author_name": s.AuthorName,
				"has_avatar":  s.AuthorHasAvatar,
				"is_self":     s.AuthorID == uid,
				"all_seen":    true,
				"items":       []map[string]any{},
			}
			groups[s.AuthorID] = g
			order = append(order, s.AuthorID)
		}
		if !s.Seen {
			g["all_seen"] = false
		}
		g["items"] = append(g["items"].([]map[string]any), map[string]any{
			"id": s.ID, "kind": s.Kind, "caption": s.Caption, "created_at": s.CreatedAt, "seen": s.Seen,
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
	viewers := make([]map[string]any, 0, len(rows))
	for _, v := range rows {
		viewers = append(viewers, map[string]any{
			"id": v.ID, "display_name": v.DisplayName, "has_avatar": v.HasAvatar, "viewed_at": v.ViewedAt,
		})
	}
	count, _ := d.St.Q.StoryViewCount(r.Context(), sid)
	writeJSON(w, http.StatusOK, map[string]any{"count": count, "viewers": viewers})
}
