//go:build integration

// Integration tests for channel invite-link management (BUG_032 / BUG_048).
//
// The regression worth pinning: expires_at was stored but never read on join,
// so a link an admin set to last one hour let people into the channel forever.
// The column existed, the create handler dropped it, and the join handler never
// looked at it — three separate places all agreeing to do nothing, which no
// compiler or type checker can notice.
//
//	go test -tags=integration ./internal/httpapi/ -run TestChannelInvite -count=1
package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/netsphereofficial-jpg/bytebox-api/internal/auth"
)

func authed(t *testing.T, actor uuid.UUID, method, path, body string) (*http.Request, *auth.Manager) {
	t.Helper()
	m := auth.NewManager("test-secret-not-a-real-key", "bytebox-test", time.Minute, time.Hour)
	tok, _, err := m.IssueAccess(actor, "user")
	if err != nil {
		t.Fatalf("issue token: %v", err)
	}
	var r *http.Request
	if body == "" {
		r = httptest.NewRequest(method, path, nil)
	} else {
		r = httptest.NewRequest(method, path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
	}
	r.Header.Set("Authorization", "Bearer "+tok)
	return r, m
}

func call(t *testing.T, h http.HandlerFunc, actor uuid.UUID, method, path, body string, params map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	r, m := authed(t, actor, method, path, body)
	// ONE route context carrying every param — withURLParam builds a fresh
	// context each call, so looping it would keep only the last key.
	if len(params) > 0 {
		rctx := chi.NewRouteContext()
		for k, v := range params {
			rctx.URLParams.Add(k, v)
		}
		r = r.WithContext(context.WithValue(r.Context(), chi.RouteCtxKey, rctx))
	}
	rec := httptest.NewRecorder()
	m.Authed(h).ServeHTTP(rec, r)
	return rec
}

func TestChannelInviteExpiryIsEnforced(t *testing.T) {
	d, pool := testDeps(t)
	ctx := context.Background()

	owner := mkUser(t, pool, 1<<30)
	joiner := mkUser(t, pool, 1<<30)
	ch := mkChannel(t, pool, owner, "private")
	idp := map[string]string{"id": ch.String()}

	// Mint a link that expires in an hour, then reach into the database and age
	// it past its expiry — the same row an hour later, without waiting an hour.
	rec := call(t, d.handleCreateChannelInvite, owner, "POST", "/v1/channels/x/invites", `{"expires_in_hours":1}`, idp)
	if rec.Code != 201 {
		t.Fatalf("create: status = %d body=%s", rec.Code, rec.Body.String())
	}
	var created struct {
		Token     string     `json:"token"`
		ExpiresAt *time.Time `json:"expires_at"`
		Expired   bool       `json:"expired"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if created.ExpiresAt == nil {
		t.Fatal("expires_in_hours was accepted but no expiry was stored — the field is being dropped again")
	}
	if created.Expired {
		t.Fatal("a link valid for an hour reported itself expired on creation")
	}

	// Still inside its window: the join is refused only because approval/ban
	// rules may apply, so assert it is NOT refused with "expired".
	rec = call(t, d.handleJoinChannelByInvite, joiner, "POST", "/v1/channels/join", `{"token":"`+created.Token+`"}`, nil)
	if rec.Code == 410 {
		t.Fatalf("unexpired link rejected as expired: %s", rec.Body.String())
	}

	// Age it.
	if _, err := pool.Exec(ctx,
		`UPDATE channel_invites SET expires_at = now() - interval '1 minute' WHERE token = $1`, created.Token); err != nil {
		t.Fatalf("age invite: %v", err)
	}
	other := mkUser(t, pool, 1<<30)
	rec = call(t, d.handleJoinChannelByInvite, other, "POST", "/v1/channels/join", `{"token":"`+created.Token+`"}`, nil)
	if rec.Code != 410 {
		t.Fatalf("expired link status = %d, want 410 — an expired invite still admits people. body=%s", rec.Code, rec.Body.String())
	}
}

func TestChannelInviteNeverExpiresByDefault(t *testing.T) {
	d, pool := testDeps(t)
	owner := mkUser(t, pool, 1<<30)
	ch := mkChannel(t, pool, owner, "private")

	rec := call(t, d.handleCreateChannelInvite, owner, "POST", "/v1/channels/x/invites", `{}`, map[string]string{"id": ch.String()})
	if rec.Code != 201 {
		t.Fatalf("create: status = %d body=%s", rec.Code, rec.Body.String())
	}
	var created struct {
		ExpiresAt *time.Time `json:"expires_at"`
		MaxUses   int32      `json:"max_uses"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &created)
	if created.ExpiresAt != nil {
		t.Fatalf("a link with no expiry requested got one: %v", created.ExpiresAt)
	}
	if created.MaxUses != 0 {
		t.Fatalf("max_uses = %d, want 0 (unlimited)", created.MaxUses)
	}
}

func TestChannelInviteListIsPermissionGated(t *testing.T) {
	d, pool := testDeps(t)
	ctx := context.Background()

	owner := mkUser(t, pool, 1<<30)
	subscriber := mkUser(t, pool, 1<<30)
	outsider := mkUser(t, pool, 1<<30)
	ch := mkChannel(t, pool, owner, "private")
	if _, err := pool.Exec(ctx,
		`INSERT INTO channel_members (channel_id, user_id, role) VALUES ($1, $2, 'subscriber')`,
		ch, subscriber); err != nil {
		t.Fatalf("subscribe: %v", err)
	}
	idp := map[string]string{"id": ch.String()}

	for _, n := range []string{`{"max_uses":5}`, `{"expires_in_hours":24}`, `{}`} {
		if rec := call(t, d.handleCreateChannelInvite, owner, "POST", "/v1/channels/x/invites", n, idp); rec.Code != 201 {
			t.Fatalf("create %s: status = %d", n, rec.Code)
		}
	}

	// The owner sees all three — a channel may hold several links at once.
	rec := call(t, d.handleListChannelInvites, owner, "GET", "/v1/channels/x/invites", "", idp)
	if rec.Code != 200 {
		t.Fatalf("owner list: status = %d body=%s", rec.Code, rec.Body.String())
	}
	var out struct {
		Invites []struct {
			Token   string `json:"token"`
			URL     string `json:"url"`
			MaxUses int32  `json:"max_uses"`
		} `json:"invites"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(out.Invites) != 3 {
		t.Fatalf("invite count = %d, want 3", len(out.Invites))
	}
	if !strings.HasPrefix(out.Invites[0].URL, "https://byteboxapp.com/c/") {
		t.Fatalf("url = %q, want a shareable channel link", out.Invites[0].URL)
	}

	// A plain subscriber must NOT be able to enumerate them: a link to a private
	// channel is the key to that channel (BUG_048).
	if rec := call(t, d.handleListChannelInvites, subscriber, "GET", "/v1/channels/x/invites", "", idp); rec.Code != 403 {
		t.Fatalf("subscriber list status = %d, want 403 — subscribers can harvest invite links", rec.Code)
	}
	if rec := call(t, d.handleListChannelInvites, outsider, "GET", "/v1/channels/x/invites", "", idp); rec.Code != 403 {
		t.Fatalf("outsider list status = %d, want 403", rec.Code)
	}
	// Nor mint one.
	if rec := call(t, d.handleCreateChannelInvite, subscriber, "POST", "/v1/channels/x/invites", `{}`, idp); rec.Code != 403 {
		t.Fatalf("subscriber create status = %d, want 403", rec.Code)
	}
}

// Delete removes one link and mints NOTHING. Rotate (the setup screen's path)
// deliberately replaces the link — and its replacement is unlimited, so using
// rotate to retire a limited link would widen access instead of narrowing it.
// The two must stay distinguishable.
func TestChannelInviteDeleteDoesNotMintAReplacement(t *testing.T) {
	d, pool := testDeps(t)
	owner := mkUser(t, pool, 1<<30)
	ch := mkChannel(t, pool, owner, "private")
	idp := map[string]string{"id": ch.String()}

	rec := call(t, d.handleCreateChannelInvite, owner, "POST", "/v1/channels/x/invites",
		`{"max_uses":10,"expires_in_hours":24}`, idp)
	if rec.Code != 201 {
		t.Fatalf("create: status = %d", rec.Code)
	}
	var created struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &created)

	del := call(t, d.handleDeleteChannelInvite, owner, "DELETE", "/v1/channels/x/invites/"+created.Token, "",
		map[string]string{"id": ch.String(), "token": created.Token})
	if del.Code != 204 {
		t.Fatalf("delete: status = %d body=%s", del.Code, del.Body.String())
	}

	list := call(t, d.handleListChannelInvites, owner, "GET", "/v1/channels/x/invites", "", idp)
	var out struct {
		Invites []struct {
			Token   string `json:"token"`
			MaxUses int32  `json:"max_uses"`
		} `json:"invites"`
	}
	_ = json.Unmarshal(list.Body.Bytes(), &out)
	if len(out.Invites) != 0 {
		t.Fatalf("after delete there are %d links, want 0 — a replacement was minted, widening access", len(out.Invites))
	}

	// A subscriber cannot delete other people's links.
	sub := mkUser(t, pool, 1<<30)
	if _, err := pool.Exec(context.Background(),
		`INSERT INTO channel_members (channel_id, user_id, role) VALUES ($1, $2, 'subscriber')`, ch, sub); err != nil {
		t.Fatalf("subscribe: %v", err)
	}
	rec = call(t, d.handleCreateChannelInvite, owner, "POST", "/v1/channels/x/invites", `{}`, idp)
	_ = json.Unmarshal(rec.Body.Bytes(), &created)
	if bad := call(t, d.handleDeleteChannelInvite, sub, "DELETE", "/v1/channels/x/invites/"+created.Token, "",
		map[string]string{"id": ch.String(), "token": created.Token}); bad.Code != 403 {
		t.Fatalf("subscriber delete status = %d, want 403", bad.Code)
	}
}

// Per-link approval is independent of the channel-wide switch: the point is a
// link that queues its joiners for review while the channel's other links keep
// admitting people directly. A join is queued when EITHER is on.
func TestChannelInvitePerLinkApproval(t *testing.T) {
	d, pool := testDeps(t)
	owner := mkUser(t, pool, 1<<30)
	ch := mkChannel(t, pool, owner, "private") // join_approval defaults false
	idp := map[string]string{"id": ch.String()}

	mint := func(body string) string {
		t.Helper()
		rec := call(t, d.handleCreateChannelInvite, owner, "POST", "/v1/channels/x/invites", body, idp)
		if rec.Code != 201 {
			t.Fatalf("create %s: status = %d body=%s", body, rec.Code, rec.Body.String())
		}
		var out struct {
			Token   string `json:"token"`
			Name    string `json:"name"`
			Approve bool   `json:"approve_new_members"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return out.Token
	}

	openTok := mint(`{"name":"Open door"}`)
	gatedTok := mint(`{"approve_new_members":true,"name":"Needs review"}`)

	// Same channel, same moment — the only difference is the link used.
	direct := mkUser(t, pool, 1<<30)
	if rec := call(t, d.handleJoinChannelByInvite, direct, "POST", "/v1/channels/join",
		`{"token":"`+openTok+`"}`, nil); rec.Code != 200 {
		t.Fatalf("open link join status = %d, want 200 body=%s", rec.Code, rec.Body.String())
	}

	queued := mkUser(t, pool, 1<<30)
	rec := call(t, d.handleJoinChannelByInvite, queued, "POST", "/v1/channels/join",
		`{"token":"`+gatedTok+`"}`, nil)
	if rec.Code != 202 {
		t.Fatalf("gated link join status = %d, want 202 (queued) body=%s", rec.Code, rec.Body.String())
	}
	// And it must NOT have admitted them.
	var n int
	if err := pool.QueryRow(context.Background(),
		`SELECT count(*) FROM channel_members WHERE channel_id = $1 AND user_id = $2`, ch, queued).Scan(&n); err != nil {
		t.Fatalf("count: %v", err)
	}
	if n != 0 {
		t.Fatal("a link requiring approval admitted the joiner directly")
	}

	// The name round-trips so an admin can tell links apart.
	list := call(t, d.handleListChannelInvites, owner, "GET", "/v1/channels/x/invites", "", idp)
	if !strings.Contains(list.Body.String(), "Needs review") || !strings.Contains(list.Body.String(), "Open door") {
		t.Fatalf("link names missing from list: %s", list.Body.String())
	}
}

func TestChannelInviteRejectsNonsense(t *testing.T) {
	d, pool := testDeps(t)
	owner := mkUser(t, pool, 1<<30)
	ch := mkChannel(t, pool, owner, "private")
	idp := map[string]string{"id": ch.String()}

	for _, body := range []string{`{"max_uses":-1}`, `{"expires_in_hours":-5}`} {
		if rec := call(t, d.handleCreateChannelInvite, owner, "POST", "/v1/channels/x/invites", body, idp); rec.Code != 400 {
			t.Fatalf("create %s: status = %d, want 400", body, rec.Code)
		}
	}
}
