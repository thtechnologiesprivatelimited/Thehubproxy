//go:build integration

// Integration tests for personal stickers.
//
// The rule that matters is ownership: a sticker is sendable precisely because
// the sender owns the file, so accepting someone else's file id here would
// create stickers that fail at send time — or, worse, hand one user a handle to
// another user's image.
//
//	go test -tags=integration ./internal/httpapi/ -run TestSticker -count=1
package httpapi

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestStickerOwnershipAndKind(t *testing.T) {
	d, pool := testDeps(t)

	owner := mkUser(t, pool, 1<<30)
	other := mkUser(t, pool, 1<<30)
	// mkFile always writes kind='doc', so images have to be marked explicitly.
	img := mkImage(t, pool, owner)
	theirs := mkImage(t, pool, other)
	// A file kind other than image would render as nothing in the picker and as
	// an undisplayable message. mkFile's default is already 'doc'.
	doc := mkFile(t, pool, owner, nil, "notes.pdf", 2048)

	add := func(actor uuid.UUID, fileID uuid.UUID, emoji string) int {
		t.Helper()
		return call(t, d.handleAddSticker, actor, "POST", "/v1/stickers",
			`{"file_id":"`+fileID.String()+`","emoji":"`+emoji+`"}`, nil).Code
	}

	if got := add(owner, img, "😀"); got != 201 {
		t.Fatalf("add own image: status = %d, want 201", got)
	}
	if got := add(owner, theirs, ""); got != 404 {
		t.Fatalf("add someone else's file: status = %d, want 404 — a sticker must be the sender's own file", got)
	}
	if got := add(owner, doc, ""); got != 400 {
		t.Fatalf("add a document: status = %d, want 400", got)
	}

	// Re-adding is idempotent: the user's intent is already satisfied, so this
	// updates the emoji rather than erroring.
	if got := add(owner, img, "🎉"); got != 201 {
		t.Fatalf("re-add: status = %d, want 201", got)
	}

	rec := call(t, d.handleListStickers, owner, "GET", "/v1/stickers", "", nil)
	var out struct {
		Stickers []struct {
			ID    string `json:"id"`
			Emoji string `json:"emoji"`
		} `json:"stickers"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(out.Stickers) != 1 {
		t.Fatalf("sticker count = %d, want 1 — re-adding duplicated the row", len(out.Stickers))
	}
	if out.Stickers[0].Emoji != "🎉" {
		t.Fatalf("emoji = %q, want the updated one", out.Stickers[0].Emoji)
	}

	// Another user's pack is their own.
	if rec := call(t, d.handleListStickers, other, "GET", "/v1/stickers", "", nil); !jsonEmptyStickers(rec.Body.Bytes()) {
		t.Fatalf("another user sees stickers they did not add: %s", rec.Body.String())
	}

	// Delete is owner-scoped.
	sid := out.Stickers[0].ID
	if got := call(t, d.handleDeleteSticker, other, "DELETE", "/v1/stickers/"+sid, "",
		map[string]string{"id": sid}).Code; got != 404 {
		t.Fatalf("delete someone else's sticker: status = %d, want 404", got)
	}
	if got := call(t, d.handleDeleteSticker, owner, "DELETE", "/v1/stickers/"+sid, "",
		map[string]string{"id": sid}).Code; got != 204 {
		t.Fatalf("delete own sticker: status = %d, want 204", got)
	}
}

// mkImage is mkFile with the kind corrected to 'image'.
func mkImage(t *testing.T, pool *pgxpool.Pool, owner uuid.UUID) uuid.UUID {
	t.Helper()
	id := mkFile(t, pool, owner, nil, "s.jpg", 2048)
	if _, err := pool.Exec(context.Background(), `UPDATE files SET kind = 'image' WHERE id = $1`, id); err != nil {
		t.Fatalf("set kind: %v", err)
	}
	return id
}

func jsonEmptyStickers(b []byte) bool {
	var out struct {
		Stickers []json.RawMessage `json:"stickers"`
	}
	_ = json.Unmarshal(b, &out)
	return len(out.Stickers) == 0
}
