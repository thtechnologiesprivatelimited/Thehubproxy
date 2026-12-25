package httpapi

import (
	"context"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// readEmoji parses and validates the {emoji} body for a reaction toggle.
func readEmoji(w http.ResponseWriter, r *http.Request) (string, bool) {
	var body struct {
		Emoji string `json:"emoji"`
	}
	if !readJSON(w, r, &body) {
		return "", false
	}
	emoji := strings.TrimSpace(body.Emoji)
	if emoji == "" || len(emoji) > 16 {
		writeErr(w, http.StatusBadRequest, "invalid_input", "a single emoji is required")
		return "", false
	}
	return emoji, true
}

// hydrateMessageReactions batches reaction aggregates for many messages (no N+1).
func (d *Deps) hydrateMessageReactions(ctx context.Context, me uuid.UUID, ids []uuid.UUID) map[uuid.UUID][]map[string]any {
	res := map[uuid.UUID][]map[string]any{}
	if len(ids) == 0 {
		return res
	}
	rows, err := d.St.Q.ListMessageReactionsBatch(ctx, db.ListMessageReactionsBatchParams{Me: me, MessageIds: ids})
	if err != nil {
		return res
	}
	for _, row := range rows {
		res[row.MessageID] = append(res[row.MessageID], map[string]any{"emoji": row.Emoji, "count": row.Count, "reacted": row.Reacted})
	}
	return res
}

// hydratePostReactions batches reaction aggregates for many channel posts.
func (d *Deps) hydratePostReactions(ctx context.Context, me uuid.UUID, ids []uuid.UUID) map[uuid.UUID][]map[string]any {
	res := map[uuid.UUID][]map[string]any{}
	if len(ids) == 0 {
		return res
	}
	rows, err := d.St.Q.ListPostReactionsBatch(ctx, db.ListPostReactionsBatchParams{Me: me, PostIds: ids})
	if err != nil {
		return res
	}
	for _, row := range rows {
		res[row.PostID] = append(res[row.PostID], map[string]any{"emoji": row.Emoji, "count": row.Count, "reacted": row.Reacted})
	}
	return res
}

// handleReactMessage toggles the caller's emoji reaction on a message and fans a
// "reaction" event to the conversation members.
func (d *Deps) handleReactMessage(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	convID, err := uuid.Parse(chi.URLParam(r, "id"))
	msgID, err2 := uuid.Parse(chi.URLParam(r, "messageId"))
	if err != nil || err2 != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "invalid id")
		return
	}
	if _, e := d.St.Q.GetConversationMember(r.Context(), db.GetConversationMemberParams{ConversationID: convID, UserID: uid}); e != nil {
		writeErr(w, http.StatusForbidden, "forbidden", "not a member of this conversation")
		return
	}
	emoji, ok := readEmoji(w, r)
	if !ok {
		return
	}
	msg, e := d.St.Q.GetMessageByID(r.Context(), msgID)
	if e != nil || msg.ConversationID != convID {
		writeErr(w, http.StatusNotFound, "not_found", "message not found")
		return
	}

	n, _ := d.St.Q.DeleteMessageReaction(r.Context(), db.DeleteMessageReactionParams{MessageID: msgID, UserID: uid, Emoji: emoji})
	on := n == 0
	if on {
		if e := d.St.Q.AddMessageReaction(r.Context(), db.AddMessageReactionParams{MessageID: msgID, UserID: uid, Emoji: emoji}); e != nil {
			writeErr(w, http.StatusInternalServerError, "db_error", "could not react")
			return
		}
	}

	rows, _ := d.St.Q.ListMessageReactions(r.Context(), db.ListMessageReactionsParams{Me: uid, MessageID: msgID})
	reactions := make([]map[string]any, 0, len(rows))
	for _, row := range rows {
		reactions = append(reactions, map[string]any{"emoji": row.Emoji, "count": row.Count, "reacted": row.Reacted})
	}

	memberIDs, _ := d.St.Q.ListConversationMemberIDs(r.Context(), convID)
	d.RT.PublishMany(r.Context(), memberIDs, map[string]any{
		"type": "reaction", "scope": "message", "conversation_id": convID,
		"message_id": msgID, "user_id": uid, "emoji": emoji, "on": on,
	})
	// Notify the message author of a new reaction — push only when they're offline
	// (online authors already get the live WS event). Never self-notify.
	if on && msg.SenderID != nil && *msg.SenderID != uid {
		author := *msg.SenderID
		if !d.RT.Online(r.Context(), []uuid.UUID{author})[author] {
			// PRIVACY: nameOf, not displayNameOf — this string is the push title on
			// the author's lock screen, and a raw display_name is a phone number.
			d.pushToUser(r.Context(), author, d.nameOf(r.Context(), uid),
				"reacted "+emoji+" to your message", "/chat/"+convID.String())
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"message_id": msgID, "reactions": reactions})
}

// handleReactPost toggles the caller's emoji reaction on a channel post and fans a
// "reaction" event to the channel subscribers. Allowed for members or, on a public
// channel, any authenticated user.
func (d *Deps) handleReactPost(w http.ResponseWriter, r *http.Request) {
	uid, _ := userID(r)
	chID, err := uuid.Parse(chi.URLParam(r, "id"))
	postID, err2 := uuid.Parse(chi.URLParam(r, "postId"))
	if err != nil || err2 != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "invalid id")
		return
	}
	ch, e := d.St.Q.GetChannel(r.Context(), chID)
	if e != nil {
		writeErr(w, http.StatusNotFound, "not_found", "channel not found")
		return
	}
	if ch.Visibility != "public" {
		if _, me := d.St.Q.GetChannelMember(r.Context(), db.GetChannelMemberParams{ChannelID: chID, UserID: uid}); me != nil {
			writeErr(w, http.StatusForbidden, "forbidden", "this channel is private")
			return
		}
	}
	emoji, ok := readEmoji(w, r)
	if !ok {
		return
	}
	post, e := d.St.Q.GetChannelPostByID(r.Context(), postID)
	if e != nil || post.ChannelID != chID {
		writeErr(w, http.StatusNotFound, "not_found", "post not found")
		return
	}

	n, _ := d.St.Q.DeletePostReaction(r.Context(), db.DeletePostReactionParams{PostID: postID, UserID: uid, Emoji: emoji})
	on := n == 0
	var removed []string
	if on {
		// One reaction per user (Telegram-style): switching to a new emoji clears
		// the previous one, so a user can't stack multiple reactions.
		existing, _ := d.St.Q.ListUserPostReactionEmojis(r.Context(), db.ListUserPostReactionEmojisParams{PostID: postID, UserID: uid})
		if len(existing) > 0 {
			removed = existing
			_ = d.St.Q.DeleteUserPostReactions(r.Context(), db.DeleteUserPostReactionsParams{PostID: postID, UserID: uid})
		}
		if e := d.St.Q.AddPostReaction(r.Context(), db.AddPostReactionParams{PostID: postID, UserID: uid, Emoji: emoji}); e != nil {
			writeErr(w, http.StatusInternalServerError, "db_error", "could not react")
			return
		}
	}

	rows, _ := d.St.Q.ListPostReactions(r.Context(), db.ListPostReactionsParams{Me: uid, PostID: postID})
	reactions := make([]map[string]any, 0, len(rows))
	for _, row := range rows {
		reactions = append(reactions, map[string]any{"emoji": row.Emoji, "count": row.Count, "reacted": row.Reacted})
	}

	subs, _ := d.St.Q.ListChannelSubscriberIDs(r.Context(), chID)
	// Tell other viewers to drop any replaced reactions, then apply this one.
	for _, re := range removed {
		d.RT.PublishMany(r.Context(), subs, map[string]any{
			"type": "reaction", "scope": "post", "channel_id": chID,
			"post_id": postID, "user_id": uid, "emoji": re, "on": false,
		})
	}
	d.RT.PublishMany(r.Context(), subs, map[string]any{
		"type": "reaction", "scope": "post", "channel_id": chID,
		"post_id": postID, "user_id": uid, "emoji": emoji, "on": on,
	})
	writeJSON(w, http.StatusOK, map[string]any{"post_id": postID, "reactions": reactions})
}
