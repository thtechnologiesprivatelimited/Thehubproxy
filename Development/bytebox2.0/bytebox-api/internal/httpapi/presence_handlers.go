package httpapi

import (
	"context"
	"encoding/json"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// handleRealtimeInbound processes a client→server WebSocket frame. Wired into the
// hub at startup. Acted on: "typing" and "delivered"; unknown types are ignored.
//
//	{"type":"typing","conversation_id":"<uuid>","on":true|false}
//	{"type":"delivered","conversation_id":"<uuid>","seq":<int>}
func (d *Deps) handleRealtimeInbound(ctx context.Context, uid uuid.UUID, raw []byte) {
	var msg struct {
		Type           string `json:"type"`
		ConversationID string `json:"conversation_id"`
		On             bool   `json:"on"`
		Seq            int64  `json:"seq"`
	}
	if err := json.Unmarshal(raw, &msg); err != nil {
		return
	}
	if msg.Type != "typing" && msg.Type != "delivered" {
		return
	}
	cid, err := uuid.Parse(msg.ConversationID)
	if err != nil {
		return
	}
	memberIDs, err := d.St.Q.ListConversationMemberIDs(ctx, cid)
	if err != nil {
		return
	}
	isMember := false
	others := make([]uuid.UUID, 0, len(memberIDs))
	for _, m := range memberIDs {
		if m == uid {
			isMember = true
		} else {
			others = append(others, m)
		}
	}
	if !isMember || len(others) == 0 {
		return
	}

	switch msg.Type {
	case "typing":
		d.RT.PublishMany(ctx, others, map[string]any{
			"type":            "typing",
			"conversation_id": cid,
			"user_id":         uid,
			"on":              msg.On,
		})
	case "delivered":
		if msg.Seq <= 0 {
			return
		}
		if err := d.St.Q.SetLastDelivered(ctx, db.SetLastDeliveredParams{ConversationID: cid, UserID: uid, LastDeliveredSeq: msg.Seq}); err != nil {
			return
		}
		// Tell the other members (the senders) their messages reached this user.
		d.RT.PublishMany(ctx, others, map[string]any{
			"type":            "receipt",
			"conversation_id": cid,
			"user_id":         uid,
			"delivered_seq":   msg.Seq,
		})
	}
}

// handleUserPresence reports whether a user is currently connected and, if not,
// when they were last seen. Used by the chat thread header.
func (d *Deps) handleUserPresence(w http.ResponseWriter, r *http.Request) {
	viewer, _ := userID(r)
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid_id", "invalid user id")
		return
	}
	p := d.loadPrivacy(r.Context(), id)
	// Respect the target's online-status and last-seen visibility settings.
	online := d.RT.Online(r.Context(), []uuid.UUID{id})[id] && d.visibleTo(r.Context(), id, viewer, p.OnlineStatus)
	out := map[string]any{"online": online}
	if !online && d.visibleTo(r.Context(), id, viewer, p.LastSeen) {
		if ts, ok := d.RT.LastSeen(r.Context(), id); ok {
			out["last_seen"] = ts
		}
	}
	writeJSON(w, http.StatusOK, out)
}
