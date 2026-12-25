//go:build integration

// Integration tests for POST /v1/stories authorization (migration 0052).
//
// These drive the REAL handler against a REAL Postgres. The rules here are the
// ones that decide who can broadcast to whom — an admin-only channel story, a
// private channel that has no outward audience, and a group story that must
// never be storable as public. A unit test with a fake store would prove only
// that the Go branches run; it would not prove the row the database accepts.
//
//	createdb bb_stories_test
//	goose -dir migrations postgres "$BB_TEST_DATABASE_URL" up
//	go test -tags=integration ./internal/httpapi/ -run TestCreateStory -count=1
package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/netsphereofficial-jpg/bytebox-api/internal/auth"
)

// postStory drives the real handler through the real auth middleware as [actor].
func postStory(t *testing.T, d *Deps, actor uuid.UUID, body string) *httptest.ResponseRecorder {
	t.Helper()
	m := auth.NewManager("test-secret-not-a-real-key", "bytebox-test", time.Minute, time.Hour)
	tok, _, err := m.IssueAccess(actor, "user")
	if err != nil {
		t.Fatalf("issue token: %v", err)
	}
	r := httptest.NewRequest("POST", "/v1/stories", strings.NewReader(body))
	r.Header.Set("Authorization", "Bearer "+tok)
	r.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	m.Authed(http.HandlerFunc(d.handleCreateStory)).ServeHTTP(rec, r)
	return rec
}

func errCode(t *testing.T, rec *httptest.ResponseRecorder) string {
	t.Helper()
	var out struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
		Code string `json:"code"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	if out.Error.Code != "" {
		return out.Error.Code
	}
	return out.Code
}

func mkChannel(t *testing.T, pool *pgxpool.Pool, owner uuid.UUID, visibility string) uuid.UUID {
	t.Helper()
	id := uuid.New()
	if _, err := pool.Exec(context.Background(),
		`INSERT INTO channels (id, owner_id, title, visibility) VALUES ($1, $2, 'T', $3)`,
		id, owner, visibility); err != nil {
		t.Fatalf("create channel: %v", err)
	}
	// handleCreateChannel adds this row right after CreateChannel, and
	// isChannelAdmin reads ONLY channel_members — never channels.owner_id — so a
	// fixture without it produces an owner who cannot administer their own
	// channel, which is not how a real channel is ever built.
	if _, err := pool.Exec(context.Background(),
		`INSERT INTO channel_members (channel_id, user_id, role) VALUES ($1, $2, 'owner')`,
		id, owner); err != nil {
		t.Fatalf("add owner member: %v", err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(context.Background(), `DELETE FROM channels WHERE id = $1`, id) })
	return id
}

// A channel story rings under the CHANNEL but is authored by an admin. Both
// facts have to survive into the feed: the admin who posted must be able to
// delete it (isSelf is false for that ring, so "is this mine?" is the wrong
// question), and a subscriber must not.
func TestChannelStoryRingIdentityAndDeleteAuthority(t *testing.T) {
	d, pool := testDeps(t)
	ctx := context.Background()

	owner := mkUser(t, pool, 1<<30)
	subscriber := mkUser(t, pool, 1<<30)
	ch := mkChannel(t, pool, owner, "public")
	if _, err := pool.Exec(ctx,
		`INSERT INTO channel_members (channel_id, user_id, role) VALUES ($1, $2, 'subscriber')`,
		ch, subscriber); err != nil {
		t.Fatalf("subscribe: %v", err)
	}
	if _, err := pool.Exec(ctx, `UPDATE channels SET title = 'Daily Bytes' WHERE id = $1`, ch); err != nil {
		t.Fatalf("title: %v", err)
	}

	f := mkFile(t, pool, owner, nil, "s.jpg", 1024).String()
	if rec := postStory(t, d, owner, `{"file_id":"`+f+`","channel_id":"`+ch.String()+`","audience":"members"}`); rec.Code != 201 {
		t.Fatalf("post channel story: %d %s", rec.Code, rec.Body.String())
	}

	list := func(actor uuid.UUID) []map[string]any {
		t.Helper()
		rec := call(t, d.handleListStories, actor, "GET", "/v1/stories", "", nil)
		if rec.Code != 200 {
			t.Fatalf("list: status = %d body=%s", rec.Code, rec.Body.String())
		}
		var out struct {
			Stories []map[string]any `json:"stories"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatalf("decode: %v", err)
		}
		return out.Stories
	}

	findChannelRing := func(groups []map[string]any) map[string]any {
		t.Helper()
		for _, g := range groups {
			if g["is_channel"] == true {
				return g
			}
		}
		t.Fatal("no channel ring in the feed")
		return nil
	}

	subRing := findChannelRing(list(subscriber))
	if subRing["author_name"] != "Daily Bytes" {
		t.Fatalf("ring name = %v, want the channel title (the posting admin must not be surfaced)", subRing["author_name"])
	}
	if subRing["is_self"] == true {
		t.Fatal("a channel ring reported is_self to a subscriber")
	}
	subItems := subRing["items"].([]any)
	if got := subItems[0].(map[string]any)["can_delete"]; got != false {
		t.Fatalf("subscriber can_delete = %v, want false", got)
	}

	ownerRing := findChannelRing(list(owner))
	if got := ownerRing["items"].([]any)[0].(map[string]any)["can_delete"]; got != true {
		t.Fatalf("posting admin can_delete = %v, want true — the admin cannot take down their own channel story", got)
	}
}

func TestCreateStoryAuthorization(t *testing.T) {
	d, pool := testDeps(t)
	ctx := context.Background()

	owner := mkUser(t, pool, 1<<30)
	outsider := mkUser(t, pool, 1<<30)

	pubCh := mkChannel(t, pool, owner, "public")
	privCh := mkChannel(t, pool, owner, "private")
	// The outsider merely SUBSCRIBES to the public channel — subscribing is not
	// permission to broadcast, which is the whole point of the admin rule.
	if _, err := pool.Exec(ctx,
		`INSERT INTO channel_members (channel_id, user_id, role) VALUES ($1, $2, 'subscriber')`,
		pubCh, outsider); err != nil {
		t.Fatalf("subscribe: %v", err)
	}

	convID := uuid.New()
	if _, err := pool.Exec(ctx, `INSERT INTO conversations (id, kind) VALUES ($1, 'group')`, convID); err != nil {
		t.Fatalf("create conversation: %v", err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(ctx, `DELETE FROM conversations WHERE id = $1`, convID) })
	if _, err := pool.Exec(ctx,
		`INSERT INTO conversation_members (conversation_id, user_id) VALUES ($1, $2)`, convID, owner); err != nil {
		t.Fatalf("add member: %v", err)
	}

	ownerFile := mkFile(t, pool, owner, nil, "s.jpg", 1024).String()
	outsiderFile := mkFile(t, pool, outsider, nil, "s.jpg", 1024).String()

	t.Run("personal story defaults to contacts", func(t *testing.T) {
		rec := postStory(t, d, owner, `{"file_id":"`+ownerFile+`"}`)
		if rec.Code != 201 {
			t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
		}
		if !strings.Contains(rec.Body.String(), `"audience":"contacts"`) {
			t.Fatalf("audience not defaulted to contacts: %s", rec.Body.String())
		}
	})

	t.Run("subscriber cannot post a channel story", func(t *testing.T) {
		rec := postStory(t, d, outsider, `{"file_id":"`+outsiderFile+`","channel_id":"`+pubCh.String()+`","audience":"members"}`)
		if rec.Code != 403 {
			t.Fatalf("status = %d, want 403 (a subscriber broadcast to the whole channel) body=%s", rec.Code, rec.Body.String())
		}
	})

	t.Run("admin posts a public channel story", func(t *testing.T) {
		rec := postStory(t, d, owner, `{"file_id":"`+ownerFile+`","channel_id":"`+pubCh.String()+`","audience":"public"}`)
		if rec.Code != 201 {
			t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
		}
	})

	t.Run("private channel refuses a public story", func(t *testing.T) {
		rec := postStory(t, d, owner, `{"file_id":"`+ownerFile+`","channel_id":"`+privCh.String()+`","audience":"public"}`)
		if rec.Code != 400 || errCode(t, rec) != "channel_private" {
			t.Fatalf("status = %d code = %q, want 400/channel_private body=%s", rec.Code, errCode(t, rec), rec.Body.String())
		}
	})

	t.Run("private channel accepts a members story", func(t *testing.T) {
		rec := postStory(t, d, owner, `{"file_id":"`+ownerFile+`","channel_id":"`+privCh.String()+`","audience":"members"}`)
		if rec.Code != 201 {
			t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
		}
	})

	t.Run("non-member cannot post a group story", func(t *testing.T) {
		rec := postStory(t, d, outsider, `{"file_id":"`+outsiderFile+`","conversation_id":"`+convID.String()+`"}`)
		if rec.Code != 403 {
			t.Fatalf("status = %d, want 403 body=%s", rec.Code, rec.Body.String())
		}
	})

	t.Run("group story cannot be made public", func(t *testing.T) {
		rec := postStory(t, d, owner, `{"file_id":"`+ownerFile+`","conversation_id":"`+convID.String()+`","audience":"public"}`)
		if rec.Code != 400 {
			t.Fatalf("status = %d, want 400 (group content escaping the group) body=%s", rec.Code, rec.Body.String())
		}
	})

	t.Run("group story is stored as members", func(t *testing.T) {
		rec := postStory(t, d, owner, `{"file_id":"`+ownerFile+`","conversation_id":"`+convID.String()+`"}`)
		if rec.Code != 201 {
			t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
		}
		if !strings.Contains(rec.Body.String(), `"audience":"members"`) {
			t.Fatalf("group story audience not members: %s", rec.Body.String())
		}
	})

	t.Run("a story cannot live on two surfaces", func(t *testing.T) {
		rec := postStory(t, d, owner,
			`{"file_id":"`+ownerFile+`","channel_id":"`+pubCh.String()+`","conversation_id":"`+convID.String()+`"}`)
		if rec.Code != 400 {
			t.Fatalf("status = %d, want 400 body=%s", rec.Code, rec.Body.String())
		}
	})

	t.Run("cannot post someone else's file", func(t *testing.T) {
		rec := postStory(t, d, owner, `{"file_id":"`+outsiderFile+`"}`)
		if rec.Code != 404 {
			t.Fatalf("status = %d, want 404 (posting a file you do not own) body=%s", rec.Code, rec.Body.String())
		}
	})
}

// A story must ring under the SURFACE it was posted to. Getting this wrong is
// invisible server-side — the story is stored, served, and simply never drawn,
// which is precisely how channel and group stories shipped with no surface at
// all.
func TestStoriesGroupByTheirSurface(t *testing.T) {
	d, pool := testDeps(t)
	ctx := context.Background()

	owner := mkUser(t, pool, 1<<30)
	ch := mkChannel(t, pool, owner, "public")

	convID := uuid.New()
	if _, err := pool.Exec(ctx, `INSERT INTO conversations (id, kind) VALUES ($1, 'group')`, convID); err != nil {
		t.Fatalf("create conversation: %v", err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(ctx, `DELETE FROM conversations WHERE id = $1`, convID) })
	if _, err := pool.Exec(ctx,
		`INSERT INTO conversation_members (conversation_id, user_id) VALUES ($1, $2)`, convID, owner); err != nil {
		t.Fatalf("add member: %v", err)
	}

	f := mkImage(t, pool, owner).String()
	// A PERSONAL story from the same author is the case that catches bad keying:
	// key a group story by its author and it merges into this ring instead of
	// getting its own, which is invisible unless the test forces the collision.
	for _, body := range []string{
		`{"file_id":"` + f + `"}`,
		`{"file_id":"` + f + `","channel_id":"` + ch.String() + `","audience":"members"}`,
		`{"file_id":"` + f + `","conversation_id":"` + convID.String() + `"}`,
	} {
		if rec := postStory(t, d, owner, body); rec.Code != 201 {
			t.Fatalf("post %s: status = %d %s", body, rec.Code, rec.Body.String())
		}
	}

	rec := call(t, d.handleListStories, owner, "GET", "/v1/stories", "", nil)
	var out struct {
		Stories []map[string]any `json:"stories"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode: %v", err)
	}

	var channelRing, groupRing map[string]any
	for _, g := range out.Stories {
		if g["is_channel"] == true {
			channelRing = g
		}
		if g["is_group"] == true {
			groupRing = g
		}
	}
	if channelRing == nil {
		t.Fatal("no channel ring — a channel story would be invisible in the app")
	}
	if groupRing == nil {
		t.Fatal("no group ring — a group story would be invisible in the app")
	}
	// The ids the client matches its rows on.
	if channelRing["channel_id"] != ch.String() {
		t.Fatalf("channel ring carries %v, want %s", channelRing["channel_id"], ch)
	}
	if groupRing["conversation_id"] != convID.String() {
		t.Fatalf("group ring carries %v, want %s", groupRing["conversation_id"], convID)
	}
	// Same author, two surfaces: they must NOT collapse into one ring.
	if channelRing["author_id"] == nil || groupRing["author_id"] == nil {
		t.Fatal("rings lost their author")
	}
	// Three surfaces, three rings. Two means the group story merged into the
	// author's personal ring — the exact failure that hid group stories.
	if len(out.Stories) != 3 {
		t.Fatalf("got %d rings, want 3 (personal, channel, group) — a story merged into the wrong surface", len(out.Stories))
	}
	// And the group ring must be its own, not the personal one wearing a flag.
	if groupRing["is_self"] == true {
		t.Fatal("the group story landed on the author's personal ring")
	}
}
