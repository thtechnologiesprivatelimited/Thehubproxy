package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

func channelJSON(c db.Channel) map[string]any {
	m := map[string]any{
		"id":                  c.ID,
		"owner_id":            c.OwnerID,
		"handle":              c.Handle,
		"title":               c.Title,
		"about":               c.About,
		"visibility":          c.Visibility,
		"subscribers":         c.SubscriberCount,
		"created_at":          c.CreatedAt,
		"has_avatar":          c.AvatarBlob != nil,
		"has_banner":          c.BannerBlob != nil,
		"auto_delete_seconds": c.AutoDeleteSeconds,
		"join_approval":       c.JoinApproval,
		"comments_enabled":    c.CommentsEnabled,
		"restrict_sharing":    c.RestrictSharing,
	}
	// Content-hash version of the avatar so clients (and Cloudflare) fetch a
	// fresh image when the photo changes, despite the long cache TTL.
	if c.AvatarBlob != nil {
		v := *c.AvatarBlob
		if len(v) > 12 {
			v = v[:12]
		}
		m["avatar_version"] = v
	}
	return m
}

func channelPostJSON(p db.ChannelPost) map[string]any {
	m := map[string]any{
		"id":         p.ID,
		"channel_id": p.ChannelID,
		"author_id":  p.AuthorID,
		"seq":        p.Seq,
		"body":       p.Body,
		"file_id":    p.FileID,
		"views":      p.ViewCount,
		"shares":     p.ShareCount,
		"comments":   p.CommentCount,
		"pinned":     p.Pinned,
		"kind":       p.Kind,
		"created_at": p.CreatedAt,
	}
	if len(p.Meta) > 0 {
		m["meta"] = json.RawMessage(p.Meta)
	}
	return m
}

func (d *Deps) channelPostJSONFull(ctx context.Context, uid uuid.UUID, p db.ChannelPost) map[string]any {
	return d.channelPostJSONWithAlbum(ctx, uid, p, d.postAlbum(ctx, p.ID))
}

// channelPostJSONWithAlbum builds the full post JSON given a pre-hydrated album
// (pass nil to fall back to the single cover). Keeps the legacy "attachment"
// (cover) for old clients while adding the ordered "attachments" array.
func (d *Deps) channelPostJSONWithAlbum(ctx context.Context, uid uuid.UUID, p db.ChannelPost, album []any) map[string]any {
	j := channelPostJSON(p)
	cover := d.attachmentJSON(ctx, p.FileID)
	if cover != nil {
		j["attachment"] = cover
	}
	if len(album) > 0 {
		j["attachments"] = album
	} else if cover != nil {
		j["attachments"] = []any{cover}
	}
	if p.Kind == "poll" {
		j["poll"] = d.pollState(ctx, p.ID, uid)
	}
	return j
}

// postAlbum returns the ordered attachment descriptors for a channel post, or nil.
func (d *Deps) postAlbum(ctx context.Context, postID uuid.UUID) []any {
	rows, err := d.St.Q.ListChannelPostAttachments(ctx, postID)
	if err != nil || len(rows) == 0 {
		return nil
	}
	out := make([]any, len(rows))
	for i, a := range rows {
		out[i] = map[string]any{"id": a.ID, "name": a.Name, "size_bytes": a.SizeBytes, "kind": a.Kind, "status": a.Status, "duration_s": a.DurationS}
	}
	return out
}

// hydratePostAttachments batch-loads album attachments for a page of posts.
func (d *Deps) hydratePostAttachments(ctx context.Context, ids []uuid.UUID) map[uuid.UUID][]any {
	res := make(map[uuid.UUID][]any, len(ids))
	if len(ids) == 0 {
		return res
	}
	rows, err := d.St.Q.ListChannelPostAttachmentsBatch(ctx, ids)
	if err != nil {
		return res
	}
	for _, a := range rows {
		res[a.PostID] = append(res[a.PostID], map[string]any{
			"id": a.ID, "name": a.Name, "size_bytes": a.SizeBytes, "kind": a.Kind, "status": a.Status, "duration_s": a.DurationS,
		})
	}
	return res
}

// pollState returns a poll post's per-option tally, total, and the caller's vote.
func (d *Deps) pollState(ctx context.Context, postID, uid uuid.UUID) map[string]any {
	rows, _ := d.St.Q.ListChannelPollTally(ctx, postID)
	tally := map[string]int64{}
	var total int64
	for _, r := range rows {
		tally[strconv.Itoa(int(r.OptionIndex))] = r.Votes
		total += r.Votes
	}
	out := map[string]any{"tally": tally, "total": total}
	if v, e := d.St.Q.GetChannelPollMyVote(ctx, db.GetChannelPollMyVoteParams{PostID: postID, UserID: uid}); e == nil {
		out["my_vote"] = v
	}
	return out
}

// handleChannelFile streams a post attachment to a member (or anyone, if public).
func (d *Deps) handleChannelFile(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	chID, err := uuid.Parse(chi.URLParam(r, "id"))
	fileID, err2 := uuid.Parse(chi.URLParam(r, "fileId"))
	if err != nil || err2 != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "invalid id")
		return
	}
	ok, aerr := d.St.Q.ChannelPostFileAuthorized(r.Context(), db.ChannelPostFileAuthorizedParams{ChannelID: chID, FileID: &fileID, UserID: uid})
	if aerr != nil || !ok {
		writeErr(w, http.StatusForbidden, "forbidden", "no access to this attachment")
		return
	}
	// Restrict Saving Content: block explicit downloads (?dl=1) for plain
	// subscribers; inline viewing still streams. Owners/admins are exempt.
	if r.URL.Query().Get("dl") == "1" {
		if ch, e := d.St.Q.GetChannel(r.Context(), chID); e == nil && ch.RestrictSharing && !d.isChannelAdmin(r.Context(), chID, uid) {
			writeErr(w, http.StatusForbidden, "sharing_disabled", "saving is disabled in this channel")
			return
		}
	}
	d.serveFileByID(w, r, fileID)
}

// handleChannelFilePoster serves a video post attachment's poster to a member
// (mirrors handleChannelFile's authorization).
func (d *Deps) handleChannelFilePoster(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	chID, err := uuid.Parse(chi.URLParam(r, "id"))
	fileID, err2 := uuid.Parse(chi.URLParam(r, "fileId"))
	if err != nil || err2 != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "invalid id")
		return
	}
	ok, aerr := d.St.Q.ChannelPostFileAuthorized(r.Context(), db.ChannelPostFileAuthorizedParams{ChannelID: chID, FileID: &fileID, UserID: uid})
	if aerr != nil || !ok {
		writeErr(w, http.StatusForbidden, "forbidden", "no access to this attachment")
		return
	}
	d.servePosterByID(w, r, fileID)
}

// handleCreateChannel creates a broadcast channel. Body:
// {title, about?, handle?, visibility(public|private)}. The creator becomes owner.
func (d *Deps) handleCreateChannel(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	var body struct {
		Title      string `json:"title"`
		About      string `json:"about"`
		Handle     string `json:"handle"`
		Visibility string `json:"visibility"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	title := strings.TrimSpace(body.Title)
	if title == "" {
		writeErr(w, http.StatusBadRequest, "invalid_input", "channel title is required")
		return
	}
	vis := body.Visibility
	if vis != "private" {
		vis = "public"
	}
	var handle *string
	if h := strings.TrimSpace(body.Handle); h != "" {
		h = strings.ToLower(strings.TrimPrefix(h, "@"))
		handle = &h
	}
	ch, err := d.St.Q.CreateChannel(r.Context(), db.CreateChannelParams{
		OwnerID: uid, Handle: handle, Title: title, About: strings.TrimSpace(body.About), Visibility: vis,
	})
	if err != nil {
		writeErr(w, http.StatusConflict, "handle_taken", "could not create channel (handle may be taken)")
		return
	}
	_ = d.St.Q.AddChannelMember(r.Context(), db.AddChannelMemberParams{ChannelID: ch.ID, UserID: uid, Role: "owner"})
	writeJSON(w, http.StatusCreated, channelJSON(ch))
}

// handleListChannels lists the caller's channels, or public channels to discover
// with ?discover=1.
func (d *Deps) handleListChannels(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	if r.URL.Query().Get("discover") == "1" {
		rows, err := d.St.Q.ListPublicChannels(r.Context())
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "db_error", "could not load channels")
			return
		}
		out := make([]map[string]any, 0, len(rows))
		for _, c := range rows {
			out = append(out, channelJSON(c))
		}
		writeJSON(w, http.StatusOK, map[string]any{"channels": out})
		return
	}
	rows, err := d.St.Q.ListMyChannels(r.Context(), uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load channels")
		return
	}
	// Flag the caller's archived channels (separate query keeps ListMyChannels'
	// row shape stable), so the app can move them into "Archived Channels".
	archivedIDs, _ := d.St.Q.ListMyArchivedChannelIDs(r.Context(), uid)
	archived := make(map[uuid.UUID]bool, len(archivedIDs))
	for _, id := range archivedIDs {
		archived[id] = true
	}
	// The caller's role per channel — so the app knows where they can post/share
	// (owner/admin), e.g. to populate the share sheet's channel destinations.
	roleRows, _ := d.St.Q.ListMyChannelRoles(r.Context(), uid)
	roles := make(map[uuid.UUID]string, len(roleRows))
	for _, rr := range roleRows {
		roles[rr.ChannelID] = rr.Role
	}
	pinnedRows, _ := d.St.Q.ListMyPinnedChannelIDs(r.Context(), uid)
	pinned := make(map[uuid.UUID]bool, len(pinnedRows))
	for _, id := range pinnedRows {
		pinned[id] = true
	}
	// Unread counts for the "My Channels" badges: how many posts landed since
	// the member last opened each channel. One query for the whole set (raw,
	// to avoid regenerating sqlc for a single additive column). GREATEST floors
	// a just-created member (last_read_seq 0 vs a high post_seq) — the badge is
	// a "peek at me" nudge, not an exact backlog count, and it self-corrects on
	// first open.
	unread := make(map[uuid.UUID]int64, len(rows))
	if urows, err := d.St.Pool.Query(r.Context(), `
		SELECT cm.channel_id, GREATEST(c.post_seq - cm.last_read_seq, 0)
		  FROM channel_members cm JOIN channels c ON c.id = cm.channel_id
		 WHERE cm.user_id = $1`, uid); err == nil {
		defer urows.Close()
		for urows.Next() {
			var cid uuid.UUID
			var n int64
			if urows.Scan(&cid, &n) == nil {
				unread[cid] = n
			}
		}
	}
	out := make([]map[string]any, 0, len(rows))
	for _, c := range rows {
		j := channelJSON(c)
		j["pinned"] = pinned[c.ID]
		if archived[c.ID] {
			j["archived"] = true
		}
		if role, ok := roles[c.ID]; ok {
			j["role"] = role
		}
		j["unread"] = unread[c.ID]
		out = append(out, j)
	}
	writeJSON(w, http.StatusOK, map[string]any{"channels": out})
}

// handleRecordPostViews counts a batch of posts as seen by the caller.
//
// The client reports post ids as they actually become visible in the feed (and
// when a video is opened), batched and debounced. Dedup is by the
// channel_post_views PK, so view_count only advances on a user's FIRST view of
// a post — re-opening the channel cannot inflate it. Before this, view_count
// was only touched by the comments handler, so essentially every post read
// "0 views" forever.
//
// Capped per call so a malformed or hostile client cannot walk the whole
// channel in one request.
func (d *Deps) handleRecordPostViews(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	cid, ok := urlID(w, r)
	if !ok {
		return
	}
	var body struct {
		PostIDs []string `json:"post_ids"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if len(body.PostIDs) == 0 {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if len(body.PostIDs) > 100 {
		body.PostIDs = body.PostIDs[:100]
	}
	ids := make([]uuid.UUID, 0, len(body.PostIDs))
	for _, s := range body.PostIDs {
		if id, err := uuid.Parse(s); err == nil {
			ids = append(ids, id)
		}
	}
	if len(ids) == 0 {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	// One statement: insert the unseen (post, user) pairs — scoped to posts
	// that really belong to this channel, so a post id from elsewhere can't be
	// credited here — and bump exactly those posts' counters.
	if _, err := d.St.Pool.Exec(r.Context(), `
		WITH ins AS (
		    INSERT INTO channel_post_views (post_id, user_id)
		    SELECT p.id, $2 FROM channel_posts p
		     WHERE p.id = ANY($3::uuid[]) AND p.channel_id = $1
		    ON CONFLICT DO NOTHING
		    RETURNING post_id
		)
		UPDATE channel_posts SET view_count = view_count + 1
		 WHERE id IN (SELECT post_id FROM ins)`, cid, uid, ids); err != nil {
		d.Log.Warn("record post views failed", "channel", cid, "err", err)
		writeErr(w, http.StatusInternalServerError, "db_error", "could not record views")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// handleMarkChannelRead advances the caller's read cursor to the channel's
// current head, clearing the unread badge. Idempotent; a no-op for a
// non-member (no row to update).
func (d *Deps) handleMarkChannelRead(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	if _, err := d.St.Pool.Exec(r.Context(), `
		UPDATE channel_members
		   SET last_read_seq = (SELECT post_seq FROM channels WHERE id = $1)
		 WHERE channel_id = $1 AND user_id = $2`, id, uid); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not mark read")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (d *Deps) handleGetChannel(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	ch, err := d.St.Q.GetChannel(r.Context(), id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "channel not found")
		return
	}
	if ch.Visibility == "private" {
		if _, e := d.St.Q.GetChannelMember(r.Context(), db.GetChannelMemberParams{ChannelID: id, UserID: uid}); e != nil {
			writeErr(w, http.StatusForbidden, "forbidden", "this channel is private")
			return
		}
	}
	out := channelJSON(ch)
	mem, memErr := d.St.Q.GetChannelMember(r.Context(), db.GetChannelMemberParams{ChannelID: id, UserID: uid})
	out["subscribed"] = memErr == nil
	out["muted"] = memErr == nil && mem.Muted
	out["archived"] = memErr == nil && mem.ArchivedAt != nil
	out["role"] = ""
	if memErr == nil {
		out["role"] = mem.Role
		if len(mem.Perms) > 0 {
			out["my_perms"] = json.RawMessage(mem.Perms)
		}
	}
	if memErr != nil {
		if pending, _ := d.St.Q.HasJoinRequest(r.Context(), db.HasJoinRequestParams{ChannelID: id, UserID: uid}); pending {
			out["join_requested"] = true
		}
	}
	// Admins get the pending-request count for the settings badge.
	if memErr == nil && (mem.Role == "owner" || mem.Role == "admin") {
		if n, e := d.St.Q.CountJoinRequests(r.Context(), id); e == nil {
			out["pending_requests"] = n
		}
	}
	writeJSON(w, http.StatusOK, out)
}

// handleSubscribeChannel joins the caller to a channel (idempotent; only the
// first join bumps the subscriber count).
func (d *Deps) handleSubscribeChannel(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	ch, err := d.St.Q.GetChannel(r.Context(), id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "channel not found")
		return
	}
	if ch.Visibility == "private" {
		writeErr(w, http.StatusForbidden, "forbidden", "this channel is invite-only")
		return
	}
	if banned, _ := d.St.Q.IsChannelBanned(r.Context(), db.IsChannelBannedParams{ChannelID: id, UserID: uid}); banned {
		writeErr(w, http.StatusForbidden, "banned", "you can't join this channel")
		return
	}
	if _, e := d.St.Q.GetChannelMember(r.Context(), db.GetChannelMemberParams{ChannelID: id, UserID: uid}); e == nil {
		w.WriteHeader(http.StatusNoContent) // already subscribed
		return
	}
	// Join approval is a PRIVATE-channel feature only — public channels are open
	// to anyone (guards any legacy public channel still carrying the flag;
	// visibility is always "public" here since private is blocked above).
	if ch.JoinApproval && ch.Visibility != "public" {
		_ = d.St.Q.AddJoinRequest(r.Context(), db.AddJoinRequestParams{ChannelID: id, UserID: uid})
		d.notify(r.Context(), ch.OwnerID, "info", ch.Title, "Someone requested to join your channel", "/channels/"+id.String())
		writeJSON(w, http.StatusAccepted, map[string]any{"status": "requested"})
		return
	}
	if _, err := d.joinChannelLimited(r.Context(), id, uid, "subscriber"); err != nil {
		if errors.Is(err, errAtCapacity) {
			writeCapacityErr(w, "channel", d.MaxChannelMembers)
			return
		}
		writeErr(w, http.StatusInternalServerError, "db_error", "could not join channel")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (d *Deps) handleGetChannelPosts(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	ch, err := d.St.Q.GetChannel(r.Context(), id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "channel not found")
		return
	}
	if ch.Visibility == "private" {
		if _, e := d.St.Q.GetChannelMember(r.Context(), db.GetChannelMemberParams{ChannelID: id, UserID: uid}); e != nil {
			writeErr(w, http.StatusForbidden, "forbidden", "this channel is private")
			return
		}
	}
	before, _ := strconv.ParseInt(r.URL.Query().Get("before"), 10, 64)
	posts, err := d.St.Q.ListChannelPosts(r.Context(), db.ListChannelPostsParams{ChannelID: id, Before: before, Lim: 50})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load posts")
		return
	}
	ids := make([]uuid.UUID, 0, len(posts))
	for _, p := range posts {
		ids = append(ids, p.ID)
	}
	reacts := d.hydratePostReactions(r.Context(), uid, ids)
	atts := d.hydratePostAttachments(r.Context(), ids)
	out := make([]map[string]any, 0, len(posts))
	for _, p := range posts {
		j := d.channelPostJSONWithAlbum(r.Context(), uid, p, atts[p.ID])
		if rs := reacts[p.ID]; len(rs) > 0 {
			j["reactions"] = rs
		}
		out = append(out, j)
	}
	writeJSON(w, http.StatusOK, map[string]any{"posts": out})
}

// handleChannelShared returns one shared-content bucket for the channel
// profile tabs: media (images+videos), files (docs/archives/apps/other),
// audio, links (posts whose body carries a URL), or polls. Same visibility
// gate as reading posts: public, or a member for private channels.
func (d *Deps) handleChannelShared(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	ch, err := d.St.Q.GetChannel(r.Context(), id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "channel not found")
		return
	}
	if ch.Visibility == "private" {
		if _, e := d.St.Q.GetChannelMember(r.Context(), db.GetChannelMemberParams{ChannelID: id, UserID: uid}); e != nil {
			writeErr(w, http.StatusForbidden, "forbidden", "this channel is private")
			return
		}
	}
	items := make([]map[string]any, 0)
	switch t := r.URL.Query().Get("type"); t {
	case "links":
		rows, err := d.St.Q.ListChannelLinkPosts(r.Context(), id)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "db_error", "could not load links")
			return
		}
		for _, p := range rows {
			items = append(items, map[string]any{"post_id": p.ID, "body": p.Body, "created_at": p.CreatedAt})
		}
	case "polls":
		posts, err := d.St.Q.ListChannelPollPosts(r.Context(), id)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "db_error", "could not load polls")
			return
		}
		for _, p := range posts {
			items = append(items, d.channelPostJSONFull(r.Context(), uid, p))
		}
	case "media", "files", "audio":
		kinds := map[string][]string{
			"media": {"image", "video"},
			"files": {"doc", "archive", "app", "other"},
			"audio": {"audio"},
		}[t]
		rows, err := d.St.Q.ListChannelSharedFiles(r.Context(), db.ListChannelSharedFilesParams{ChannelID: id, Kinds: kinds})
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "db_error", "could not load shared files")
			return
		}
		for _, f := range rows {
			items = append(items, map[string]any{
				"post_id":    f.PostID,
				"created_at": f.CreatedAt,
				"attachment": map[string]any{"id": f.FileID, "name": f.Name, "kind": f.Kind, "size_bytes": f.SizeBytes, "duration_s": f.DurationS},
			})
		}
	default:
		writeErr(w, http.StatusBadRequest, "invalid_input", "type must be media|files|audio|links|polls")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

// handleCreateChannelPost publishes a post (owner/admin only), fans it to
// subscribers over the realtime hub, and sends each a durable notification.
func (d *Deps) handleCreateChannelPost(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	if !d.hasChannelPerm(r.Context(), id, uid, "post") {
		writeErr(w, http.StatusForbidden, "forbidden", "you don't have permission to post here")
		return
	}
	var body struct {
		Body    string          `json:"body"`
		FileID  string          `json:"file_id"`
		FileIDs []string        `json:"file_ids"`
		Kind    string          `json:"kind"`
		Meta    json.RawMessage `json:"meta"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	text := strings.TrimSpace(body.Body)
	// Album: an ordered list of owned files; the first is the cover (channel_posts.file_id).
	fileIDs := d.resolveOwnedFileIDs(r.Context(), uid, body.FileID, body.FileIDs)
	var fileID *uuid.UUID
	if len(fileIDs) > 0 {
		fileID = &fileIDs[0]
	}
	kind := body.Kind
	if kind == "" {
		kind = "text"
	}
	// Rich post types (Telegram attach panel) carry their payload in meta.
	rich := kind == "location" || kind == "poll" || kind == "contact"
	if text == "" && len(fileIDs) == 0 && !rich {
		writeErr(w, http.StatusBadRequest, "invalid_input", "post body or file is required")
		return
	}
	if rich && len(body.Meta) == 0 {
		writeErr(w, http.StatusBadRequest, "invalid_input", "this post type requires details")
		return
	}
	var meta []byte
	if len(body.Meta) > 0 {
		meta = []byte(body.Meta)
	}

	var post db.ChannelPost
	err := d.St.WithTx(r.Context(), func(q *db.Queries) error {
		seq, e := q.NextChannelSeq(r.Context(), id)
		if e != nil {
			return e
		}
		post, e = q.CreateChannelPost(r.Context(), db.CreateChannelPostParams{
			ChannelID: id, AuthorID: &uid, Seq: seq, Body: text, FileID: fileID, Kind: kind, Meta: meta,
		})
		if e != nil {
			return e
		}
		for i, fid := range fileIDs {
			if e = q.AddChannelPostAttachment(r.Context(), db.AddChannelPostAttachmentParams{PostID: post.ID, FileID: fid, Position: int32(i)}); e != nil {
				return e
			}
		}
		return nil
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not publish post")
		return
	}

	subs, _ := d.St.Q.ListChannelSubscriberIDs(r.Context(), id)
	event := map[string]any{"type": "channel_post", "channel_id": id, "post": d.channelPostJSONFull(r.Context(), uid, post)}
	d.RT.PublishMany(r.Context(), subs, event) // realtime reaches everyone, muted or not

	// Notification fan-out goes through the SAME path as the ingester
	// (notify.Dispatcher.NotifyChannelPost). This used to be a per-subscriber
	// loop calling notify(), which was wrong three times over:
	//
	//   - It sent through SendToAllRich, which sets no AndroidConfig — no
	//     "posts" channel id and no high priority — so a manual post arrived
	//     without a heads-up banner while an auto-ingested one peeked. Same
	//     product event, two different deliveries.
	//   - It ran one INSERT + one device-token SELECT + one goroutine PER
	//     SUBSCRIBER, inside the request. This channel now holds the whole user
	//     base (~7.8k), so publishing one post meant ~15k sequential queries and
	//     thousands of single-token FCM calls before the poster got a response.
	//   - It carried no thumbnail, and used the raw body as the notification
	//     text rather than push.Preview's first non-empty line.
	//
	// The shared path does one bulk INSERT, one JOIN for tokens and one batched
	// send, and it prunes + logs delivery counts like every other rail.
	notifyBody := text
	if notifyBody == "" {
		switch kind {
		case "location":
			notifyBody = "📍 Location"
		case "poll":
			notifyBody = "📊 Poll"
		case "contact":
			notifyBody = "👤 Contact"
		default:
			notifyBody = "Shared a file"
		}
	}
	if d.Notify != nil {
		// Detached from the request: the fan-out is best-effort and must not
		// hold the poster's response open, nor be cancelled when it returns.
		ctx := context.WithoutCancel(r.Context())
		go d.Notify.NotifyChannelPost(ctx, id, post.ID, &uid, notifyBody, "")
	}
	writeJSON(w, http.StatusCreated, d.channelPostJSONFull(r.Context(), uid, post))
}

// handlePublicChannelPostPoster serves a post's thumbnail with NO auth, and only
// for a public channel.
//
// It exists for one reason: FCM fetches notification images server-side, from
// Google's infrastructure, with no way to attach a bearer token. Every push
// thumbnail therefore has to sit behind a public URL. The exposure is
// deliberately narrow — a still frame from a post in a channel anyone can browse
// and subscribe to, which is the same class of data /v1/shares/{token}/poster
// has always served publicly. The file bytes stay behind the authed route at
// /v1/channels/{id}/files/{fileId}. PublicChannelPostPosterFile enforces
// visibility = 'public' in SQL, so a private channel resolves to nothing here no
// matter what ids are guessed.
// publicPostPosterURL is the push-thumbnail URL for a post, or "" when there is
// nothing to show. Mirrors the Dispatcher's copy for the worker-side fan-out.
func (d *Deps) publicPostPosterURL(ctx context.Context, channelID, postID uuid.UUID) string {
	if d.PublicAPIURL == "" || postID == uuid.Nil {
		return ""
	}
	fileID, err := d.St.Q.PublicChannelPostPosterFile(ctx, db.PublicChannelPostPosterFileParams{
		PostID: postID, ChannelID: channelID,
	})
	if err != nil || fileID == nil {
		return ""
	}
	return strings.TrimRight(d.PublicAPIURL, "/") +
		"/v1/channels/" + channelID.String() + "/posts/" + postID.String() + "/poster?still=1"
}

func (d *Deps) handlePublicChannelPostPoster(w http.ResponseWriter, r *http.Request) {
	chID, err := uuid.Parse(chi.URLParam(r, "id"))
	postID, err2 := uuid.Parse(chi.URLParam(r, "postId"))
	if err != nil || err2 != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "invalid id")
		return
	}
	fileID, qerr := d.St.Q.PublicChannelPostPosterFile(r.Context(), db.PublicChannelPostPosterFileParams{
		PostID: postID, ChannelID: chID,
	})
	if qerr != nil || fileID == nil {
		writeErr(w, http.StatusNotFound, "not_found", "no poster")
		return
	}
	d.servePosterByID(w, r, *fileID)
}

func (d *Deps) handlePinChannel(w http.ResponseWriter, r *http.Request) {
	d.setChannelPinned(w, r, true)
}
func (d *Deps) handleUnpinChannel(w http.ResponseWriter, r *http.Request) {
	d.setChannelPinned(w, r, false)
}

// setChannelPinned pins or unpins a channel for the caller.
//
// The pin belongs to the member, so it requires membership and nothing more —
// a subscriber orders their own list, and an owner has no say in it.
func (d *Deps) setChannelPinned(w http.ResponseWriter, r *http.Request, pinned bool) {
	uid, _ := userID(r)
	cid, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_input", "bad channel id")
		return
	}
	if _, err := d.St.Q.GetChannelMember(r.Context(), db.GetChannelMemberParams{ChannelID: cid, UserID: uid}); err != nil {
		writeErr(w, http.StatusForbidden, "forbidden", "join the channel first")
		return
	}
	// Same plan cap as chats, enforced on the way IN only: unpinning is never
	// blocked, and pins already over the cap are left alone so a downgrade does
	// not silently delete an arrangement made while paying.
	if pinned {
		limit := d.limitsFor(r.Context(), uid).MaxPinnedChats
		n, err := d.St.Q.CountPinnedChannels(r.Context(), db.CountPinnedChannelsParams{
			UserID: uid, ExceptChannelID: cid,
		})
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "db_error", "could not update channel")
			return
		}
		if int(n) >= limit {
			writeErr(w, http.StatusConflict, "pin_limit_reached",
				"You can pin up to "+strconv.Itoa(limit)+" chats. Unpin one first, or upgrade for more.")
			return
		}
	}
	if err := d.St.Q.SetChannelPinned(r.Context(), db.SetChannelPinnedParams{ChannelID: cid, UserID: uid, Pinned: pinned}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not update channel")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
