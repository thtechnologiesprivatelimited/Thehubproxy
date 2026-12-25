package httpapi

import (
	"net/http"
	"strconv"
	"strings"
	"time"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// handleSearchFiles powers in-app search with optional facets:
//
//	q=<text> · kind=image|video|audio|doc|archive|other · from/to=RFC3339 or
//	YYYY-MM-DD · min_size/max_size=bytes. An empty/zero facet means "no filter".
func (d *Deps) handleSearchFiles(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	q := r.URL.Query()
	params := db.SearchFilesParams{
		OwnerID: uid,
		Q:       strings.TrimSpace(q.Get("q")),
		Kind:    strings.TrimSpace(q.Get("kind")),
		MinSize: parseInt64(q.Get("min_size"), 0),
		MaxSize: parseInt64(q.Get("max_size"), 0),
	}
	if t, ok := parseFlexTime(q.Get("from")); ok {
		params.From = &t
	}
	if t, ok := parseFlexTime(q.Get("to")); ok {
		params.To = &t
	}
	files, err := d.St.Q.SearchFiles(r.Context(), params)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "search failed")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"files": filesOut(files)})
}

// handleDuplicateFiles surfaces blobs the caller has stored more than once and
// the bytes reclaimable by removing the extra copies. Feeds Byte AI's cleanup
// suggestion (the dedup model means duplicates cost real quota even though they
// share one physical blob).
func (d *Deps) handleDuplicateFiles(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	rows, err := d.St.Q.ListDuplicateGroups(r.Context(), uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not analyze files")
		return
	}
	var reclaimable int64
	out := make([]map[string]any, 0, len(rows))
	for _, g := range rows {
		reclaimable += g.SizeBytes * (g.Copies - 1)
		out = append(out, map[string]any{
			"blob_sha256": g.BlobSha256,
			"size_bytes":  g.SizeBytes,
			"copies":      g.Copies,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"groups": out, "reclaimable_bytes": reclaimable})
}

// handleGlobalSearch powers the unified Telegram-style search bar: categorized
// buckets — matching users/contacts, messages across the caller's conversations,
// posts across their channels, and public channels to discover. Chats and the
// caller's own channels are filtered client-side from already-loaded lists.
func (d *Deps) handleGlobalSearch(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if len([]rune(q)) < 2 {
		writeJSON(w, http.StatusOK, map[string]any{"users": []any{}, "messages": []any{}, "channel_posts": []any{}, "public_channels": []any{}})
		return
	}
	pat := "%" + q + "%"
	ctx := r.Context()

	// Users bucket. Same query — and therefore the same guards — as
	// /v1/search/users: skipped for phone-shaped input and below 3 characters,
	// otherwise this endpoint is simply the softer door into the enumeration
	// that was just closed there. Qpre is prefix-anchored against username only.
	users := make([]map[string]any, 0, 8)
	if len([]rune(q)) >= 3 && !looksLikePhone(q) {
		pre := q + "%"
		if rows, err := d.St.Q.SearchUsersByName(ctx, db.SearchUsersByNameParams{Me: uid, Q: pat, Qpre: &pre}); err == nil {
			// Privacy: the display_name KEY stays (clients read it), but the VALUE
			// is now viewerName — this bucket used to emit stored names verbatim,
			// i.e. the signup phone number, with no masking whatsoever.
			contacts := d.contactNames(ctx, uid)
			for _, u := range rows {
				users = append(users, map[string]any{
					"id": u.ID, "display_name": viewerName(uid, u.ID, u.DisplayName, u.Username, contacts), "username": u.Username,
					"has_avatar": u.AvatarUrl != nil && *u.AvatarUrl != "", "avatar_url": u.AvatarUrl,
				})
			}
		}
	}

	msgs := make([]map[string]any, 0, 12)
	if rows, err := d.St.Q.SearchAllMyMessages(ctx, db.SearchAllMyMessagesParams{Me: uid, Q: pat}); err == nil {
		for _, m := range rows {
			msgs = append(msgs, map[string]any{
				"id": m.ID, "conversation_id": m.ConversationID, "body": m.Body,
				"kind": m.Kind, "title": m.Title, "created_at": m.CreatedAt,
			})
		}
	}

	posts := make([]map[string]any, 0, 8)
	if rows, err := d.St.Q.SearchAllMyChannelPosts(ctx, db.SearchAllMyChannelPostsParams{Me: uid, Q: pat}); err == nil {
		for _, p := range rows {
			posts = append(posts, map[string]any{
				"id": p.ID, "channel_id": p.ChannelID, "seq": p.Seq, "body": p.Body,
				"channel_title": p.ChannelTitle, "created_at": p.CreatedAt,
			})
		}
	}

	chans := make([]map[string]any, 0, 12)
	if rows, err := d.St.Q.SearchPublicChannelsQ(ctx, pat); err == nil {
		for _, c := range rows {
			chans = append(chans, channelJSON(c))
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"users": users, "messages": msgs, "channel_posts": posts, "public_channels": chans,
	})
}

// handleSearchMedia backs the search bar's Media / Files / Music / Voice / Links
// tabs: the caller's messages carrying an attachment of the requested type
// (?type=media|files|audio|links), optionally narrowed by ?q=.
func (d *Deps) handleSearchMedia(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	typ := strings.TrimSpace(r.URL.Query().Get("type"))
	switch typ {
	case "media", "files", "audio", "links":
	default:
		writeJSON(w, http.StatusOK, map[string]any{"items": []any{}})
		return
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	rows, err := d.St.Q.SearchMyMedia(r.Context(), db.SearchMyMediaParams{Me: uid, Type: typ, Qpat: "%" + q + "%"})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "search failed")
		return
	}
	items := make([]map[string]any, 0, len(rows))
	for _, m := range rows {
		items = append(items, map[string]any{
			"id": m.ID, "conversation_id": m.ConversationID, "body": m.Body,
			"file_id": m.FileID, "file_name": m.FileName, "file_kind": m.FileKind,
			"conv_kind": m.ConvKind, "conv_title": m.ConvTitle, "created_at": m.CreatedAt,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func parseInt64(s string, def int64) int64 {
	if n, err := strconv.ParseInt(strings.TrimSpace(s), 10, 64); err == nil {
		return n
	}
	return def
}

func parseFlexTime(s string) (time.Time, bool) {
	s = strings.TrimSpace(s)
	if s == "" {
		return time.Time{}, false
	}
	for _, layout := range []string{time.RFC3339, "2006-01-02"} {
		if t, err := time.Parse(layout, s); err == nil {
			return t, true
		}
	}
	return time.Time{}, false
}
