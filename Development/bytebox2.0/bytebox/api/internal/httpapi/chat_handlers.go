package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"regexp"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/netsphereofficial-jpg/bytebox-api/internal/ingest"
	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// attachmentJSON returns a compact descriptor for a file attachment, or nil.
func (d *Deps) attachmentJSON(ctx context.Context, fileID *uuid.UUID) map[string]any {
	if fileID == nil {
		return nil
	}
	f, err := d.St.Q.GetFileByID(ctx, *fileID)
	if err != nil {
		return map[string]any{"id": *fileID}
	}
	m := map[string]any{"id": f.ID, "name": f.Name, "size_bytes": f.SizeBytes, "kind": f.Kind, "status": f.Status, "duration_s": f.DurationS}
	// Presigned poster URL, inline in the payload.
	//
	// Without this every video thumbnail costs an extra round trip: the client
	// had to call the poster endpoint with ?resolve=1 just to learn where the
	// bytes live, so a channel of 20 video posts fired 20 sequential resolves
	// and the feed sat on black play-badge placeholders for seconds (founder
	// report, 2026-08-14). Presigning is a local HMAC — no network, no storage
	// call — so folding it into the payload the client already fetches removes
	// the hop entirely. Best-effort: on any failure the client falls back to
	// its existing resolve path.
	if f.PosterKey != nil && *f.PosterKey != "" && d.PresignDownloads {
		if u, ok, perr := d.Blobs.PresignGet(ctx, *f.PosterKey, downloadPresignTTL, "image/jpeg", "poster.jpg", true); perr == nil && ok {
			m["poster_url"] = u
		}
	}
	return m
}

// maxAlbumFiles caps a grouped-media album. Raised above Telegram's 10 so users
// can share more files in one go (chat, group, and channel).
const maxAlbumFiles = 30

// resolveOwnedFileIDs merges a legacy single file_id with the new file_ids array,
// preserves order, drops duplicates, and caps the album at maxAlbumFiles. The
// first element becomes the cover (messages.file_id).
//
// Files the caller owns attach directly. A file the caller does NOT own but CAN
// access (a received chat/channel attachment being shared/forwarded) is cloned
// into their own vault — same content blob, no re-upload — so the share actually
// carries the file instead of silently dropping it. Truly inaccessible ids drop.
func (d *Deps) resolveOwnedFileIDs(ctx context.Context, uid uuid.UUID, single string, many []string) []uuid.UUID {
	raw := many
	if len(raw) == 0 && single != "" {
		raw = []string{single}
	}
	out := make([]uuid.UUID, 0, len(raw))
	seen := make(map[uuid.UUID]bool, len(raw))
	for _, s := range raw {
		if len(out) >= maxAlbumFiles {
			break
		}
		fid, err := uuid.Parse(s)
		if err != nil || seen[fid] {
			continue
		}
		seen[fid] = true
		if _, e := d.St.Q.GetFile(ctx, db.GetFileParams{ID: fid, OwnerID: uid}); e == nil {
			out = append(out, fid) // owned — attach directly
			continue
		}
		// Not owned: share a received file by cloning it (if the caller may see it).
		if ok, e := d.St.Q.FileAccessibleByUser(ctx, db.FileAccessibleByUserParams{FileID: fid, UserID: uid}); e == nil && ok {
			if cloned, e := d.St.Q.CloneFileForUser(ctx, db.CloneFileForUserParams{OwnerID: uid, SrcID: fid}); e == nil {
				out = append(out, cloned.ID)
			}
		}
	}
	return out
}

// messageAlbum returns the ordered attachment descriptors for a message, or nil
// when it has no album rows (pre-migration / legacy single-file messages).
func (d *Deps) messageAlbum(ctx context.Context, msgID uuid.UUID) []any {
	rows, err := d.St.Q.ListMessageAttachments(ctx, msgID)
	if err != nil || len(rows) == 0 {
		return nil
	}
	out := make([]any, len(rows))
	for i, a := range rows {
		out[i] = map[string]any{"id": a.ID, "name": a.Name, "size_bytes": a.SizeBytes, "kind": a.Kind, "status": a.Status, "duration_s": a.DurationS}
	}
	return out
}

// hydrateMessageAttachments batch-loads album attachments for a page of messages
// (one query, no N+1), keyed by message id and ordered by album position.
func (d *Deps) hydrateMessageAttachments(ctx context.Context, ids []uuid.UUID) map[uuid.UUID][]any {
	res := make(map[uuid.UUID][]any, len(ids))
	if len(ids) == 0 {
		return res
	}
	rows, err := d.St.Q.ListMessageAttachmentsBatch(ctx, ids)
	if err != nil {
		return res
	}
	for _, a := range rows {
		res[a.MessageID] = append(res[a.MessageID], map[string]any{
			"id": a.ID, "name": a.Name, "size_bytes": a.SizeBytes, "kind": a.Kind, "status": a.Status, "duration_s": a.DurationS,
		})
	}
	return res
}

// serveFileByID streams a file's bytes by id WITHOUT an owner check — callers
// must authorize access (conversation/channel membership) before calling.
func (d *Deps) serveFileByID(w http.ResponseWriter, r *http.Request, fileID uuid.UUID) {
	f, err := d.St.Q.GetFileByID(r.Context(), fileID)
	if err != nil || f.BlobSha256 == nil {
		writeErr(w, http.StatusNotFound, "not_found", "file not found")
		return
	}
	blob, err := d.St.Q.GetBlob(r.Context(), *f.BlobSha256)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "blob missing")
		return
	}
	inline := f.Kind == "video" || f.Kind == "image" || f.Kind == "audio"
	if r.URL.Query().Get("dl") == "1" {
		inline = false
	}
	// Direct-from-R2 when the client asks (?resolve=1): hand back a presigned GET
	// so the bytes stream straight from R2 instead of proxying through the box —
	// the big win for chat/channel video streaming + attachment downloads. Auth +
	// any restrict-sharing gate already happened in the caller.
	if d.tryResolve(w, r, blob.ObjectKey, blob.Mime, f.Name, inline) {
		return
	}
	rsc, _, err := d.Blobs.Open(r.Context(), blob.ObjectKey)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "content unavailable")
		return
	}
	defer rsc.Close()
	w.Header().Set("Content-Type", blob.Mime)
	w.Header().Set("Accept-Ranges", "bytes")
	disp := "attachment"
	if inline {
		disp = "inline"
	}
	w.Header().Set("Content-Disposition", disp+"; filename=\""+sanitizeFilename(f.Name)+"\"")
	http.ServeContent(w, r, f.Name, f.UpdatedAt, rsc)
}

// handleConversationFile streams a message attachment to a conversation member.
func (d *Deps) handleConversationFile(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	convID, err := uuid.Parse(chi.URLParam(r, "id"))
	fileID, err2 := uuid.Parse(chi.URLParam(r, "fileId"))
	if err != nil || err2 != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "invalid id")
		return
	}
	ok, aerr := d.St.Q.MessageFileAuthorized(r.Context(), db.MessageFileAuthorizedParams{ConversationID: convID, FileID: &fileID, UserID: uid})
	if aerr != nil || !ok {
		writeErr(w, http.StatusForbidden, "forbidden", "no access to this attachment")
		return
	}
	d.serveFileByID(w, r, fileID)
}

// servePosterByID streams a video attachment's poster thumbnail (image/jpeg,
// produced by the transcode worker). The caller must already have authorized
// access to the underlying file.
func (d *Deps) servePosterByID(w http.ResponseWriter, r *http.Request, fileID uuid.UUID) {
	f, err := d.St.Q.GetFileByID(r.Context(), fileID)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "no poster")
		return
	}
	// Ingested (system-owned) videos carry a short looping animated preview
	// (preview.webp) that the channel feed renders in place of a still thumbnail —
	// the few-second clip shown before you open the full video. Deterministic key
	// (no schema column); fall through to the still poster when it isn't there yet.
	if f.OwnerID == ingest.SystemUserID && f.Kind == "video" {
		previewKey := "media/" + fileID.String() + "/preview.webp"
		if _, exists, _ := d.Blobs.Stat(r.Context(), previewKey); exists {
			if d.tryResolve(w, r, previewKey, "image/webp", "preview.webp", true) {
				return
			}
			d.serveObject(w, r, previewKey, "image/webp", "preview.webp", true)
			return
		}
	}
	if f.PosterKey == nil {
		writeErr(w, http.StatusNotFound, "not_found", "no poster")
		return
	}
	// Direct-from-R2 when asked (?resolve=1): posters otherwise proxy their bytes
	// through this single box, which is the thumbnail-loading bottleneck in a
	// chat/channel full of videos. Access was already authorized by the caller.
	if d.tryResolve(w, r, *f.PosterKey, "image/jpeg", "poster.jpg", true) {
		return
	}
	d.serveObject(w, r, *f.PosterKey, "image/jpeg", "poster.jpg", true)
}

// handleConversationFilePoster serves a video attachment's poster to a
// conversation member (mirrors handleConversationFile's membership auth).
func (d *Deps) handleConversationFilePoster(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	convID, err := uuid.Parse(chi.URLParam(r, "id"))
	fileID, err2 := uuid.Parse(chi.URLParam(r, "fileId"))
	if err != nil || err2 != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "invalid id")
		return
	}
	ok, aerr := d.St.Q.MessageFileAuthorized(r.Context(), db.MessageFileAuthorizedParams{ConversationID: convID, FileID: &fileID, UserID: uid})
	if aerr != nil || !ok {
		writeErr(w, http.StatusForbidden, "forbidden", "no access to this attachment")
		return
	}
	d.servePosterByID(w, r, fileID)
}

// handleWS upgrades the authenticated request to the realtime feed.
func (d *Deps) handleWS(w http.ResponseWriter, r *http.Request) {
	uid, ok := userID(r)
	if !ok {
		writeErr(w, http.StatusUnauthorized, "unauthorized", "no session")
		return
	}
	d.RT.Serve(w, r, uid)
}

func messageJSON(m db.Message) map[string]any {
	j := map[string]any{
		"id":              m.ID,
		"conversation_id": m.ConversationID,
		"sender_id":       m.SenderID,
		"seq":             m.Seq,
		"body":            m.Body,
		"file_id":         m.FileID,
		"kind":            m.Kind,
		"created_at":      m.CreatedAt,
		"reply_to_id":     m.ReplyToID,
		"edited_at":       m.EditedAt,
		"is_deleted":      m.IsDeleted,
	}
	if len(m.Meta) > 0 {
		j["meta"] = json.RawMessage(m.Meta)
	}
	if m.ForwardFromMessageID != nil || m.ForwardFromUserID != nil {
		j["forward_from"] = map[string]any{"message_id": m.ForwardFromMessageID, "user_id": m.ForwardFromUserID}
	}
	return j
}

// messagePollState mirrors pollState for poll messages: per-option tally, total,
// and the caller's current vote.
func (d *Deps) messagePollState(ctx context.Context, msgID, uid uuid.UUID) map[string]any {
	rows, _ := d.St.Q.ListMessagePollTally(ctx, msgID)
	tally := map[string]int64{}
	var total int64
	for _, r := range rows {
		tally[strconv.Itoa(int(r.OptionIndex))] = r.Votes
		total += r.Votes
	}
	out := map[string]any{"tally": tally, "total": total}
	if v, e := d.St.Q.GetMessagePollMyVote(ctx, db.GetMessagePollMyVoteParams{MessageID: msgID, UserID: uid}); e == nil {
		out["my_vote"] = v
	}
	return out
}

// messageJSONFull adds attachment metadata, plus a compact preview of the message
// this one replies to (so the client can render the quoted bar without a refetch).
func (d *Deps) messageJSONFull(ctx context.Context, uid uuid.UUID, m db.Message) map[string]any {
	return d.messageJSONWithAlbum(ctx, uid, m, d.messageAlbum(ctx, m.ID))
}

// messageJSONWithAlbum builds the full message JSON given a pre-hydrated album
// (pass nil to fall back to the single cover). Keeps the legacy "attachment"
// (cover) for old clients while adding the ordered "attachments" array. List
// endpoints pass a batch-hydrated album to avoid an N+1. [uid] is the caller,
// used to surface their own poll vote.
func (d *Deps) messageJSONWithAlbum(ctx context.Context, uid uuid.UUID, m db.Message, album []any) map[string]any {
	j := messageJSON(m)
	cover := d.attachmentJSON(ctx, m.FileID)
	if cover != nil {
		j["attachment"] = cover
	}
	if len(album) > 0 {
		j["attachments"] = album
	} else if cover != nil {
		j["attachments"] = []any{cover} // synthesize from cover for legacy/pre-migration rows
	}
	if m.Kind == "poll" {
		j["poll"] = d.messagePollState(ctx, m.ID, uid)
	}
	if m.ReplyToID != nil {
		if rm, err := d.St.Q.GetMessageByID(ctx, *m.ReplyToID); err == nil {
			j["reply_to"] = map[string]any{
				"id": rm.ID, "sender_id": rm.SenderID, "body": rm.Body, "is_deleted": rm.IsDeleted,
			}
		}
	}
	return j
}

func (d *Deps) conversationJSON(ctx context.Context, viewer uuid.UUID, c db.Conversation) map[string]any {
	members, _ := d.St.Q.ListConversationMemberUsers(ctx, c.ID)
	contacts := d.contactNames(ctx, viewer)
	mem := make([]map[string]any, 0, len(members))
	for _, m := range members {
		// PRIVACY: never emit a member's raw display_name — phone signup used to
		// seed it with the E.164 number. viewerName gives you your own name, your
		// saved alias for a contact, else the @handle-backed safe name. [contacts]
		// is loaded once above, so this stays O(1) per member.
		mem = append(mem, map[string]any{"id": m.ID, "name": viewerName(viewer, m.ID, m.DisplayName, m.Username, contacts), "username": m.Username, "avatar_url": m.AvatarUrl, "role": m.Role, "last_read_seq": m.LastReadSeq, "last_delivered_seq": m.LastDeliveredSeq})
	}
	return map[string]any{
		"id":              c.ID,
		"kind":            c.Kind,
		"title":           c.Title,
		"last_message_at": c.LastMessageAt,
		"msg_seq":         c.MsgSeq,
		"members":         mem,
		"muted":           false,
	}
}

// handleCreateConversation starts (or returns the existing) conversation. Body:
// {user_ids: [...], title?}. Two participants → direct (deduped); more → group.
func (d *Deps) handleCreateConversation(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	var body struct {
		UserIDs []string `json:"user_ids"`
		Title   string   `json:"title"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	members := map[uuid.UUID]bool{uid: true}
	for _, s := range body.UserIDs {
		if id, err := uuid.Parse(strings.TrimSpace(s)); err == nil {
			members[id] = true
		}
	}
	if len(members) < 2 {
		writeErr(w, http.StatusBadRequest, "invalid_input", "at least one other user is required")
		return
	}

	kind := "group"
	var title *string
	if len(members) == 2 {
		kind = "direct"
		var other uuid.UUID
		for id := range members {
			if id != uid {
				other = id
			}
		}
		if blocked, _ := d.St.Q.IsBlockedBetween(r.Context(), db.IsBlockedBetweenParams{A: uid, B: other}); blocked {
			writeErr(w, http.StatusForbidden, "blocked", "you can't start a chat with this user")
			return
		}
		if existing, err := d.St.Q.GetDirectConversation(r.Context(), db.GetDirectConversationParams{UserID: uid, UserID_2: other}); err == nil {
			writeJSON(w, http.StatusOK, d.conversationJSON(r.Context(), uid, existing))
			return
		}
	} else if t := strings.TrimSpace(body.Title); t != "" {
		title = &t
	}

	conv, err := d.St.Q.CreateConversation(r.Context(), db.CreateConversationParams{Kind: kind, Title: title, CreatedBy: &uid})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not create conversation")
		return
	}
	for id := range members {
		role := "member"
		if id == uid {
			role = "owner"
		}
		_ = d.St.Q.AddConversationMember(r.Context(), db.AddConversationMemberParams{ConversationID: conv.ID, UserID: id, Role: role})
	}
	writeJSON(w, http.StatusCreated, d.conversationJSON(r.Context(), uid, conv))
}

// handleSavedConversation gets-or-creates the caller's Saved Messages
// self-conversation (Telegram-style personal notes/files space).
func (d *Deps) handleSavedConversation(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	ctx := r.Context()
	if existing, err := d.St.Q.GetSavedConversation(ctx, uid); err == nil {
		writeJSON(w, http.StatusOK, d.conversationJSON(ctx, uid, existing))
		return
	}
	conv, err := d.St.Q.CreateConversation(ctx, db.CreateConversationParams{Kind: "saved", Title: nil, CreatedBy: &uid})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not open saved messages")
		return
	}
	_ = d.St.Q.AddConversationMember(ctx, db.AddConversationMemberParams{ConversationID: conv.ID, UserID: uid, Role: "owner"})
	writeJSON(w, http.StatusOK, d.conversationJSON(ctx, uid, conv))
}

func (d *Deps) handleListConversations(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	rows, err := d.St.Q.ListUserConversations(r.Context(), uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not list conversations")
		return
	}
	contacts := d.contactNames(r.Context(), uid)

	// Load every conversation's members once, collecting all peers so presence
	// (gated by each peer's online-status privacy) resolves in a single batched
	// pass rather than one Redis round-trip + privacy lookup per conversation.
	memberRows := make([][]db.ListConversationMemberUsersRow, len(rows))
	peerSet := make(map[uuid.UUID]struct{})
	for i, c := range rows {
		members, _ := d.St.Q.ListConversationMemberUsers(r.Context(), c.ID)
		memberRows[i] = members
		for _, m := range members {
			if m.ID != uid {
				peerSet[m.ID] = struct{}{}
			}
		}
	}
	peerIDs := make([]uuid.UUID, 0, len(peerSet))
	for id := range peerSet {
		peerIDs = append(peerIDs, id)
	}
	online := d.onlineForViewer(r.Context(), uid, peerIDs)

	out := make([]map[string]any, 0, len(rows))
	for i, c := range rows {
		members := memberRows[i]
		mem := make([]map[string]any, 0, len(members))
		for _, m := range members {
			// PRIVACY: same rule as conversationJSON — the chat list is the widest
			// fan-out of peer names in the app, so it must never carry a raw
			// display_name (historically a phone number). [contacts] is preloaded
			// once for the whole request above; do not move it inside this loop.
			mem = append(mem, map[string]any{"id": m.ID, "name": viewerName(uid, m.ID, m.DisplayName, m.Username, contacts), "username": m.Username, "avatar_url": m.AvatarUrl, "role": m.Role, "online": online[m.ID], "last_read_seq": m.LastReadSeq, "last_delivered_seq": m.LastDeliveredSeq})
		}
		unread := c.MsgSeq - c.LastReadSeq
		if unread < 0 {
			unread = 0
		}
		out = append(out, map[string]any{
			"id":              c.ID,
			"kind":            c.Kind,
			"title":           c.Title,
			"last_message_at": c.LastMessageAt,
			"last_body":       c.LastBody,
			"last_sender_id":  c.LastSenderID,
			// Enough to describe a captionless attachment. The client turns
			// these into "Photo" / "7 photos" / "Voice message" rather than
			// printing an empty body as "no messages".
			"last_kind":        c.LastKind,
			"last_file_kind":   c.LastFileKind,
			"last_attachments": c.LastAttachments,
			"last_deleted":     c.LastDeleted,
			// A tick on our own last message asks "has anyone else read it".
			"last_seq":      c.LastSeq,
			"peer_read_seq": c.PeerReadSeq,
			"unread":        unread,
			"members":       mem,
			"pinned":        c.PinnedAt != nil,
			"archived":      c.ArchivedAt != nil,
			"muted":         c.Muted,
			"has_avatar":    c.HasAvatar,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"conversations": out})
}

func (d *Deps) handleGetMessages(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	if _, err := d.St.Q.GetConversationMember(r.Context(), db.GetConversationMemberParams{ConversationID: id, UserID: uid}); err != nil {
		writeErr(w, http.StatusForbidden, "forbidden", "not a member of this conversation")
		return
	}
	before, _ := strconv.ParseInt(r.URL.Query().Get("before"), 10, 64)
	msgs, err := d.St.Q.ListMessages(r.Context(), db.ListMessagesParams{ConversationID: id, Before: before, Lim: 50})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load messages")
		return
	}
	ids := make([]uuid.UUID, 0, len(msgs))
	for _, m := range msgs {
		ids = append(ids, m.ID)
	}
	reacts := d.hydrateMessageReactions(r.Context(), uid, ids)
	atts := d.hydrateMessageAttachments(r.Context(), ids)
	out := make([]map[string]any, 0, len(msgs))
	for _, m := range msgs {
		j := d.messageJSONWithAlbum(r.Context(), uid, m, atts[m.ID])
		if rs := reacts[m.ID]; len(rs) > 0 {
			j["reactions"] = rs
		}
		out = append(out, j)
	}
	writeJSON(w, http.StatusOK, map[string]any{"messages": out})
}

// handleSendMessage posts a message (text and/or a file the caller owns),
// publishes it to all members over the realtime hub, and pushes offline members.
func (d *Deps) handleSendMessage(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	if _, err := d.St.Q.GetConversationMember(r.Context(), db.GetConversationMemberParams{ConversationID: id, UserID: uid}); err != nil {
		writeErr(w, http.StatusForbidden, "forbidden", "not a member of this conversation")
		return
	}
	// In a 1:1 conversation, a block (either direction) severs messaging.
	memberIDs, _ := d.St.Q.ListConversationMemberIDs(r.Context(), id)
	if len(memberIDs) == 2 {
		other := memberIDs[0]
		if other == uid {
			other = memberIDs[1]
		}
		if blocked, _ := d.St.Q.IsBlockedBetween(r.Context(), db.IsBlockedBetweenParams{A: uid, B: other}); blocked {
			writeErr(w, http.StatusForbidden, "blocked", "you can't message this user")
			return
		}
	}
	var body struct {
		Body      string          `json:"body"`
		FileID    string          `json:"file_id"`
		FileIDs   []string        `json:"file_ids"`
		ReplyToID string          `json:"reply_to_id"`
		Kind      string          `json:"kind"`
		Meta      json.RawMessage `json:"meta"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	text := strings.TrimSpace(body.Body)
	// Album: an ordered list of owned files; the first is the cover (messages.file_id).
	fileIDs := d.resolveOwnedFileIDs(r.Context(), uid, body.FileID, body.FileIDs)
	var fileID *uuid.UUID
	if len(fileIDs) > 0 {
		fileID = &fileIDs[0]
	}
	kind := body.Kind
	if kind == "" {
		kind = "text"
	}
	// Rich message types (Telegram attach panel) carry their payload in meta.
	rich := kind == "location" || kind == "live_location" || kind == "poll" || kind == "contact"
	// Optional reply — must reference a message in this same conversation.
	var replyTo *uuid.UUID
	if body.ReplyToID != "" {
		if rid, err := uuid.Parse(body.ReplyToID); err == nil {
			if rm, e := d.St.Q.GetMessageByID(r.Context(), rid); e == nil && rm.ConversationID == id {
				replyTo = &rid
			}
		}
	}
	if text == "" && len(fileIDs) == 0 && !rich {
		writeErr(w, http.StatusBadRequest, "invalid_input", "message body or file is required")
		return
	}
	if rich && len(body.Meta) == 0 {
		writeErr(w, http.StatusBadRequest, "invalid_input", "this message type requires details")
		return
	}
	var meta []byte
	if len(body.Meta) > 0 {
		meta = []byte(body.Meta)
	}

	var msg db.Message
	err := d.St.WithTx(r.Context(), func(q *db.Queries) error {
		seq, e := q.NextConversationSeq(r.Context(), id)
		if e != nil {
			return e
		}
		msg, e = q.CreateMessage(r.Context(), db.CreateMessageParams{
			ConversationID: id, SenderID: &uid, Seq: seq, Body: text, FileID: fileID, ReplyToID: replyTo, Kind: kind, Meta: meta,
		})
		if e != nil {
			return e
		}
		for i, fid := range fileIDs {
			if e = q.AddMessageAttachment(r.Context(), db.AddMessageAttachmentParams{MessageID: msg.ID, FileID: fid, Position: int32(i)}); e != nil {
				return e
			}
		}
		return nil
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not send message")
		return
	}
	d.deliverMessage(r.Context(), id, msg, uid, memberIDs)
	writeJSON(w, http.StatusCreated, d.messageJSONFull(r.Context(), uid, msg))
}

// deliverMessage marks the sender caught-up, fans the new message to all members
// over the realtime hub, and pushes offline members. Pass memberIDs if already
// loaded, else nil to fetch them.
func (d *Deps) deliverMessage(ctx context.Context, convID uuid.UUID, msg db.Message, senderUID uuid.UUID, memberIDs []uuid.UUID) {
	if memberIDs == nil {
		memberIDs, _ = d.St.Q.ListConversationMemberIDs(ctx, convID)
	}
	_ = d.St.Q.SetLastRead(ctx, db.SetLastReadParams{ConversationID: convID, UserID: senderUID, LastReadSeq: msg.Seq})
	d.RT.PublishMany(ctx, memberIDs, map[string]any{"type": "message", "conversation_id": convID, "message": d.messageJSONFull(ctx, senderUID, msg)})
	// PRIVACY: the push title is the sender's name on a stranger's lock screen.
	// It used to be the raw display_name, i.e. the sender's phone number. Resolved
	// once here (not per recipient) through nameOf, which falls back to the handle.
	senderName := d.nameOf(ctx, senderUID)
	// Route in the tray title: a group message used to arrive titled with the
	// bare sender name, indistinguishable from a DM — Telegram shows
	// "Sender @ Group" and users read the absence as "where did this come
	// from?". One PK read; conversations.title is NULL for direct chats, so DMs
	// (and 'saved') keep the plain sender title, and an untitled group falls
	// back to it too rather than emitting a dangling separator.
	title := senderName
	var groupTitle string
	if conv, err := d.St.Q.GetConversation(ctx, convID); err == nil &&
		conv.Kind == "group" && conv.Title != nil && strings.TrimSpace(*conv.Title) != "" {
		groupTitle = strings.TrimSpace(*conv.Title)
		title = senderName + " · " + groupTitle
	}
	preview := msg.Body
	if preview == "" {
		preview = "Sent a file"
	}
	// Specific framing per member — a single push each (no double-notify): the
	// author of a replied-to message gets "replied to you", @mentioned members
	// get "mentioned you", everyone else the normal preview.
	var replyAuthor uuid.UUID
	if msg.ReplyToID != nil {
		if rm, e := d.St.Q.GetMessageByID(ctx, *msg.ReplyToID); e == nil && rm.SenderID != nil {
			replyAuthor = *rm.SenderID
		}
	}
	mentioned := d.mentionedMembers(ctx, msg.Body, memberIDs)
	// Members who muted this conversation still get the realtime message above,
	// but no push notification.
	muted := map[uuid.UUID]bool{}
	if ids, e := d.St.Q.ListMutedMemberIDs(ctx, convID); e == nil {
		for _, id := range ids {
			muted[id] = true
		}
	}
	// Route data for client-side rendering (subtext etc.); the title above
	// already carries it for the FCM-drawn tray.
	extra := map[string]string{"sender": senderName}
	if groupTitle != "" {
		extra["conv_title"] = groupTitle
	}
	for _, mid := range memberIDs {
		if mid == senderUID || muted[mid] {
			continue
		}
		// Tapping a chat push opens the conversation it came from, not the
		// notification list.
		convLink := "/chat/" + convID.String()
		switch {
		case mid == replyAuthor:
			d.pushToUserData(ctx, mid, title, "replied to you: "+preview, convLink, extra)
		case mentioned[mid]:
			d.pushToUserData(ctx, mid, title, "mentioned you: "+preview, convLink, extra)
		default:
			d.pushToUserData(ctx, mid, title, preview, convLink, extra)
		}
	}
}

var mentionRe = regexp.MustCompile(`@(\w+)`)

// mentionedMembers resolves @username tokens in [body] to the set of member IDs
// they refer to (so only real members of this conversation are flagged).
func (d *Deps) mentionedMembers(ctx context.Context, body string, memberIDs []uuid.UUID) map[uuid.UUID]bool {
	out := map[uuid.UUID]bool{}
	matches := mentionRe.FindAllStringSubmatch(body, -1)
	if len(matches) == 0 {
		return out
	}
	members := map[uuid.UUID]bool{}
	for _, m := range memberIDs {
		members[m] = true
	}
	for _, m := range matches {
		uname := strings.ToLower(m[1])
		if u, err := d.St.Q.GetUserByUsername(ctx, strPtr(uname)); err == nil && members[u.ID] {
			out[u.ID] = true
		}
	}
	return out
}

func (d *Deps) handleMarkConversationRead(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	id, ok := urlID(w, r)
	if !ok {
		return
	}
	var body struct {
		Seq int64 `json:"seq"`
	}
	_ = readJSON(w, r, &body)
	if err := d.St.Q.SetLastRead(r.Context(), db.SetLastReadParams{ConversationID: id, UserID: uid, LastReadSeq: body.Seq}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not update read state")
		return
	}
	// Emit a "seen" receipt to the other members so senders can paint ✓✓-blue —
	// unless the reader turned read receipts off (then nobody sees their seen).
	if body.Seq > 0 && d.loadPrivacy(r.Context(), uid).ReadReceipts {
		memberIDs, _ := d.St.Q.ListConversationMemberIDs(r.Context(), id)
		others := make([]uuid.UUID, 0, len(memberIDs))
		for _, m := range memberIDs {
			if m != uid {
				others = append(others, m)
			}
		}
		if len(others) > 0 {
			d.RT.PublishMany(r.Context(), others, map[string]any{
				"type":            "receipt",
				"conversation_id": id,
				"user_id":         uid,
				"read_seq":        body.Seq,
			})
		}
	}
	w.WriteHeader(http.StatusNoContent)
}
