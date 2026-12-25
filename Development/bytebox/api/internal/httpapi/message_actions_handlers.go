package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// convMessageIDs parses {id} (conversation) and {messageId} from the path.
func convMessageIDs(w http.ResponseWriter, r *http.Request) (uuid.UUID, uuid.UUID, bool) {
	convID, err := uuid.Parse(chi.URLParam(r, "id"))
	msgID, err2 := uuid.Parse(chi.URLParam(r, "messageId"))
	if err != nil || err2 != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "invalid id")
		return uuid.Nil, uuid.Nil, false
	}
	return convID, msgID, true
}

// requireMember writes a 403 and returns false if uid isn't in the conversation.
func (d *Deps) requireMember(w http.ResponseWriter, r *http.Request, convID, uid uuid.UUID) bool {
	if _, err := d.St.Q.GetConversationMember(r.Context(), db.GetConversationMemberParams{ConversationID: convID, UserID: uid}); err != nil {
		writeErr(w, http.StatusForbidden, "forbidden", "not a member of this conversation")
		return false
	}
	return true
}

// handleForwardMessage copies a message the caller can see into another
// conversation, recording its origin. Body: {message_id}. {id} is the target.
func (d *Deps) handleForwardMessage(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	target, ok := urlID(w, r)
	if !ok {
		return
	}
	if !d.requireMember(w, r, target, uid) {
		return
	}
	var body struct {
		MessageID string `json:"message_id"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	srcID, err := uuid.Parse(strings.TrimSpace(body.MessageID))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_input", "a message_id is required")
		return
	}
	src, err := d.St.Q.GetMessageByID(r.Context(), srcID)
	if err != nil {
		writeErr(w, http.StatusNotFound, "not_found", "message not found")
		return
	}
	// The caller must be able to see the source message.
	if _, e := d.St.Q.GetConversationMember(r.Context(), db.GetConversationMemberParams{ConversationID: src.ConversationID, UserID: uid}); e != nil {
		writeErr(w, http.StatusForbidden, "forbidden", "no access to that message")
		return
	}
	// Respect blocks on a 1:1 target.
	memberIDs, _ := d.St.Q.ListConversationMemberIDs(r.Context(), target)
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
	if src.IsDeleted {
		writeErr(w, http.StatusBadRequest, "invalid_input", "can't forward a deleted message")
		return
	}

	// The forwarded message credits the ORIGINAL author (follow a forward chain).
	origUser := src.SenderID
	if src.ForwardFromUserID != nil {
		origUser = src.ForwardFromUserID
	}
	origMsg := src.ID
	if src.ForwardFromMessageID != nil {
		origMsg = *src.ForwardFromMessageID
	}

	// Preserve the source album so a forwarded multi-file message stays an album.
	srcAlbum, _ := d.St.Q.ListMessageAttachments(r.Context(), src.ID)

	var msg db.Message
	err = d.St.WithTx(r.Context(), func(q *db.Queries) error {
		seq, e := q.NextConversationSeq(r.Context(), target)
		if e != nil {
			return e
		}
		msg, e = q.CreateMessage(r.Context(), db.CreateMessageParams{
			ConversationID: target, SenderID: &uid, Seq: seq, Body: src.Body, FileID: src.FileID,
			ForwardFromMessageID: &origMsg, ForwardFromUserID: origUser, Kind: src.Kind, Meta: src.Meta,
		})
		if e != nil {
			return e
		}
		for _, a := range srcAlbum {
			if e = q.AddMessageAttachment(r.Context(), db.AddMessageAttachmentParams{MessageID: msg.ID, FileID: a.ID, Position: a.Position}); e != nil {
				return e
			}
		}
		return nil
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not forward message")
		return
	}
	d.deliverMessage(r.Context(), target, msg, uid, memberIDs)
	writeJSON(w, http.StatusCreated, d.messageJSONFull(r.Context(), uid, msg))
}

// handleEditMessage updates a message's text (author only, not deleted) and fans
// a "message_edited" event.
func (d *Deps) handleEditMessage(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	convID, msgID, ok := convMessageIDs(w, r)
	if !ok {
		return
	}
	if !d.requireMember(w, r, convID, uid) {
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
		writeErr(w, http.StatusBadRequest, "invalid_input", "edited text can't be empty (delete instead)")
		return
	}
	msg, err := d.St.Q.UpdateMessageBody(r.Context(), db.UpdateMessageBodyParams{ID: msgID, ConversationID: convID, SenderID: &uid, Body: text})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeErr(w, http.StatusForbidden, "forbidden", "you can only edit your own messages")
			return
		}
		writeErr(w, http.StatusInternalServerError, "db_error", "could not edit message")
		return
	}
	memberIDs, _ := d.St.Q.ListConversationMemberIDs(r.Context(), convID)
	d.RT.PublishMany(r.Context(), memberIDs, map[string]any{"type": "message_edited", "conversation_id": convID, "message": d.messageJSONFull(r.Context(), uid, msg)})
	writeJSON(w, http.StatusOK, d.messageJSONFull(r.Context(), uid, msg))
}

// handleConversationShared returns one shared-content bucket for the group
// profile tabs: media, files, audio, links, or polls — members only. Mirrors
// handleChannelShared for the conversation scope.
func (d *Deps) handleConversationShared(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	convID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "invalid id")
		return
	}
	if !d.requireMember(w, r, convID, uid) {
		return
	}
	items := make([]map[string]any, 0)
	switch t := r.URL.Query().Get("type"); t {
	case "links":
		rows, err := d.St.Q.ListConversationLinkMessages(r.Context(), convID)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "db_error", "could not load links")
			return
		}
		for _, m := range rows {
			items = append(items, map[string]any{"post_id": m.ID, "body": m.Body, "created_at": m.CreatedAt})
		}
	case "polls":
		msgs, err := d.St.Q.ListConversationPollMessages(r.Context(), convID)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "db_error", "could not load polls")
			return
		}
		for _, m := range msgs {
			items = append(items, d.messageJSONFull(r.Context(), uid, m))
		}
	case "media", "files", "audio":
		kinds := map[string][]string{
			"media": {"image", "video"},
			"files": {"doc", "archive", "app", "other"},
			"audio": {"audio"},
		}[t]
		rows, err := d.St.Q.ListConversationSharedFiles(r.Context(), db.ListConversationSharedFilesParams{ConversationID: convID, Kinds: kinds})
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "db_error", "could not load shared files")
			return
		}
		for _, f := range rows {
			items = append(items, map[string]any{
				"post_id":    f.MessageID,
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

// handleUpdateLiveLocation moves a live-location message's pin (sender only)
// or ends the share ({"stop":true} snaps live_until to now). Members get the
// updated message as a standard "message_edited" event, so clients repaint the
// bubble in place with no dedicated event type.
func (d *Deps) handleUpdateLiveLocation(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	convID, msgID, ok := convMessageIDs(w, r)
	if !ok {
		return
	}
	if !d.requireMember(w, r, convID, uid) {
		return
	}
	var body struct {
		Lat  *float64 `json:"lat"`
		Lng  *float64 `json:"lng"`
		Stop bool     `json:"stop"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	patch := map[string]any{}
	if body.Lat != nil && body.Lng != nil {
		if *body.Lat < -90 || *body.Lat > 90 || *body.Lng < -180 || *body.Lng > 180 {
			writeErr(w, http.StatusBadRequest, "invalid_input", "coordinates out of range")
			return
		}
		patch["lat"] = *body.Lat
		patch["lng"] = *body.Lng
	}
	if body.Stop {
		patch["live_until"] = time.Now().UTC().Format(time.RFC3339)
	}
	if len(patch) == 0 {
		writeErr(w, http.StatusBadRequest, "invalid_input", "nothing to update")
		return
	}
	raw, _ := json.Marshal(patch)
	msg, err := d.St.Q.UpdateMessageLiveLocation(r.Context(), db.UpdateMessageLiveLocationParams{ID: msgID, ConversationID: convID, SenderID: &uid, Patch: raw})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeErr(w, http.StatusForbidden, "forbidden", "you can only update your own live location")
			return
		}
		writeErr(w, http.StatusInternalServerError, "db_error", "could not update live location")
		return
	}
	memberIDs, _ := d.St.Q.ListConversationMemberIDs(r.Context(), convID)
	d.RT.PublishMany(r.Context(), memberIDs, map[string]any{"type": "message_edited", "conversation_id": convID, "message": d.messageJSONFull(r.Context(), uid, msg)})
	writeJSON(w, http.StatusOK, d.messageJSONFull(r.Context(), uid, msg))
}

// handleDeleteMessage soft-deletes a message (author only) and fans a
// "message_deleted" event; the row stays for seq integrity.
func (d *Deps) handleDeleteMessage(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	convID, msgID, ok := convMessageIDs(w, r)
	if !ok {
		return
	}
	if !d.requireMember(w, r, convID, uid) {
		return
	}
	msg, err := d.St.Q.SoftDeleteMessage(r.Context(), db.SoftDeleteMessageParams{ID: msgID, ConversationID: convID, SenderID: &uid})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeErr(w, http.StatusForbidden, "forbidden", "you can only delete your own messages")
			return
		}
		writeErr(w, http.StatusInternalServerError, "db_error", "could not delete message")
		return
	}
	// Deleting also unpins it and drops its album (so the files stop authorizing).
	_ = d.St.Q.UnpinMessage(r.Context(), db.UnpinMessageParams{ConversationID: convID, MessageID: msgID})
	_ = d.St.Q.DeleteMessageAttachments(r.Context(), msgID)
	memberIDs, _ := d.St.Q.ListConversationMemberIDs(r.Context(), convID)
	d.RT.PublishMany(r.Context(), memberIDs, map[string]any{"type": "message_deleted", "conversation_id": convID, "message_id": msgID})
	writeJSON(w, http.StatusOK, d.messageJSONFull(r.Context(), uid, msg))
}

// handleVoteMessagePoll records the caller's vote on a poll message and returns
// the updated tally. Any conversation member may vote (one vote; re-vote moves it).
func (d *Deps) handleVoteMessagePoll(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	convID, msgID, ok := convMessageIDs(w, r)
	if !ok {
		return
	}
	if !d.requireMember(w, r, convID, uid) {
		return
	}
	var body struct {
		Option int32 `json:"option"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if err := d.St.Q.VoteMessagePoll(r.Context(), db.VoteMessagePollParams{MessageID: msgID, UserID: uid, OptionIndex: body.Option}); err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not record vote")
		return
	}
	writeJSON(w, http.StatusOK, d.messagePollState(r.Context(), msgID, uid))
}

// handlePinMessage pins (POST) or unpins (DELETE) a message for the whole
// conversation and fans a "pin" event. Any member may pin.
func (d *Deps) handlePinMessage(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	convID, msgID, ok := convMessageIDs(w, r)
	if !ok {
		return
	}
	if !d.requireMember(w, r, convID, uid) {
		return
	}
	pinned := r.Method == http.MethodPost
	if pinned {
		msg, err := d.St.Q.GetMessageByID(r.Context(), msgID)
		if err != nil || msg.ConversationID != convID {
			writeErr(w, http.StatusNotFound, "not_found", "message not found")
			return
		}
		if err := d.St.Q.PinMessage(r.Context(), db.PinMessageParams{ConversationID: convID, MessageID: msgID, PinnedBy: &uid}); err != nil {
			writeErr(w, http.StatusInternalServerError, "db_error", "could not pin message")
			return
		}
	} else {
		if err := d.St.Q.UnpinMessage(r.Context(), db.UnpinMessageParams{ConversationID: convID, MessageID: msgID}); err != nil {
			writeErr(w, http.StatusInternalServerError, "db_error", "could not unpin message")
			return
		}
	}
	memberIDs, _ := d.St.Q.ListConversationMemberIDs(r.Context(), convID)
	d.RT.PublishMany(r.Context(), memberIDs, map[string]any{"type": "pin", "conversation_id": convID, "message_id": msgID, "pinned": pinned, "by": uid})
	w.WriteHeader(http.StatusNoContent)
}

// handleListPins returns the conversation's pinned messages (newest first).
func (d *Deps) handleListPins(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	convID, ok := urlID(w, r)
	if !ok {
		return
	}
	if !d.requireMember(w, r, convID, uid) {
		return
	}
	pins, err := d.St.Q.ListPinnedMessages(r.Context(), convID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db_error", "could not load pinned messages")
		return
	}
	out := make([]map[string]any, 0, len(pins))
	for _, m := range pins {
		out = append(out, d.messageJSONFull(r.Context(), uid, m))
	}
	writeJSON(w, http.StatusOK, map[string]any{"pins": out})
}
