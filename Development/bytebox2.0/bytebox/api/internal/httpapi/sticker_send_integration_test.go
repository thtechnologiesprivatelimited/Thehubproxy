//go:build integration

// End-to-end test for SENDING a sticker, which is the part the picker and the
// bubble-less renderer sit on top of.
//
// Worth its own test because a sticker message is the one place three separate
// rules meet: the send path authorizes by file ownership, the kind has to
// survive the round trip (the client renders on kind == 'sticker', and without
// it every sticker appears as an ordinary photo in a bubble), and the
// attachment has to come back so there is something to draw.
//
//	go test -tags=integration ./internal/httpapi/ -run TestSendSticker -count=1
package httpapi

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/google/uuid"
)

func TestSendStickerRoundTrip(t *testing.T) {
	d, pool := testDeps(t)
	ctx := context.Background()

	sender := mkUser(t, pool, 1<<30)
	peer := mkUser(t, pool, 1<<30)

	convID := uuid.New()
	if _, err := pool.Exec(ctx, `INSERT INTO conversations (id, kind) VALUES ($1, 'direct')`, convID); err != nil {
		t.Fatalf("create conversation: %v", err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(ctx, `DELETE FROM conversations WHERE id = $1`, convID) })
	for _, u := range []uuid.UUID{sender, peer} {
		if _, err := pool.Exec(ctx,
			`INSERT INTO conversation_members (conversation_id, user_id) VALUES ($1, $2)`, convID, u); err != nil {
			t.Fatalf("add member: %v", err)
		}
	}

	sticker := mkImage(t, pool, sender)
	if rec := call(t, d.handleAddSticker, sender, "POST", "/v1/stickers",
		`{"file_id":"`+sticker.String()+`"}`, nil); rec.Code != 201 {
		t.Fatalf("add sticker: status = %d", rec.Code)
	}

	idp := map[string]string{"id": convID.String()}
	send := func(actor uuid.UUID, fileID uuid.UUID) (int, map[string]any) {
		t.Helper()
		rec := call(t, d.handleSendMessage, actor, "POST", "/v1/conversations/x/messages",
			`{"kind":"sticker","file_id":"`+fileID.String()+`"}`, idp)
		var out map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return rec.Code, out
	}

	code, msg := send(sender, sticker)
	if code != 201 {
		t.Fatalf("send sticker: status = %d", code)
	}
	// The kind must survive. Losing it is silent: the message still delivers and
	// still shows a picture, just wrapped in a bubble like any other photo.
	if msg["kind"] != "sticker" {
		t.Fatalf("kind = %v, want sticker — the client renders on this", msg["kind"])
	}
	if msg["attachment"] == nil {
		t.Fatal("no attachment on the sent sticker — nothing for the client to draw")
	}

	// The peer CAN re-send it, and should: they received the sticker, so
	// resolveOwnedFileIDs clones it into their own files and attaches the clone.
	// That is the forward-a-received-file path, not a leak — the assertion worth
	// making is that a CLONE is attached, never the sender's original row.
	code, echoed := send(peer, sticker)
	if code != 201 {
		t.Fatalf("peer re-sending a received sticker: status = %d", code)
	}
	att, _ := echoed["attachment"].(map[string]any)
	if att == nil {
		t.Fatal("peer's re-send lost its attachment")
	}
	if att["id"] == sticker.String() {
		t.Fatal("peer's message points at the sender's original file rather than a clone")
	}

	// A stranger with no access to the file cannot attach it at all: no
	// ownership, no visibility, nothing to clone.
	stranger := mkUser(t, pool, 1<<30)
	if _, err := pool.Exec(ctx,
		`INSERT INTO conversation_members (conversation_id, user_id) VALUES ($1, $2)`, convID, stranger); err != nil {
		t.Fatalf("add stranger: %v", err)
	}
	outsiderFile := mkImage(t, pool, mkUser(t, pool, 1<<30))
	rec2 := call(t, d.handleSendMessage, stranger, "POST", "/v1/conversations/x/messages",
		`{"kind":"sticker","file_id":"`+outsiderFile.String()+`"}`, idp)
	if rec2.Code == 201 {
		t.Fatalf("a member attached a file they have no access to: %s", rec2.Body.String())
	}

	// And it comes back on read with the kind intact.
	rec := call(t, d.handleGetMessages, peer, "GET", "/v1/conversations/x/messages", "", idp)
	if rec.Code != 200 {
		t.Fatalf("get messages: status = %d body=%s", rec.Code, rec.Body.String())
	}
	var page struct {
		Messages []struct {
			Kind       string         `json:"kind"`
			Attachment map[string]any `json:"attachment"`
		} `json:"messages"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &page); err != nil {
		t.Fatalf("decode: %v", err)
	}
	found := false
	for _, m := range page.Messages {
		if m.Kind == "sticker" && m.Attachment != nil {
			found = true
		}
	}
	if !found {
		t.Fatalf("no sticker message came back for the recipient: %s", rec.Body.String())
	}
}
