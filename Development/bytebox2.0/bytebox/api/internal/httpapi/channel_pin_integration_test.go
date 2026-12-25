//go:build integration

// Integration tests for pinning a channel.
//
// The pin belongs to the MEMBER, not the channel: one subscriber keeping a
// channel at the top of their own list must not move anybody else's, and must
// not require any authority over the channel itself.
//
//	go test -tags=integration ./internal/httpapi/ -run TestChannelPin -count=1
package httpapi

import (
	"context"
	"testing"

	"github.com/google/uuid"
)

func TestChannelPinIsPerMember(t *testing.T) {
	d, pool := testDeps(t)

	owner := mkUser(t, pool, 1<<30)
	alice := mkUser(t, pool, 1<<30)
	stranger := mkUser(t, pool, 1<<30)

	var ch uuid.UUID
	if err := pool.QueryRow(context.Background(),
		`INSERT INTO channels (owner_id, title, visibility) VALUES ($1,'Pins','private') RETURNING id`,
		owner).Scan(&ch); err != nil {
		t.Fatalf("insert channel: %v", err)
	}
	for _, u := range []uuid.UUID{owner, alice} {
		role := "subscriber"
		if u == owner {
			role = "owner"
		}
		if _, err := pool.Exec(context.Background(),
			`INSERT INTO channel_members (channel_id, user_id, role) VALUES ($1,$2,$3)`, ch, u, role); err != nil {
			t.Fatalf("insert member: %v", err)
		}
	}

	pin := func(actor uuid.UUID) int {
		t.Helper()
		return call(t, d.handlePinChannel, actor, "POST", "/v1/channels/"+ch.String()+"/pin", "",
			map[string]string{"id": ch.String()}).Code
	}
	unpin := func(actor uuid.UUID) int {
		t.Helper()
		return call(t, d.handleUnpinChannel, actor, "DELETE", "/v1/channels/"+ch.String()+"/pin", "",
			map[string]string{"id": ch.String()}).Code
	}
	pinnedFor := func(u uuid.UUID) bool {
		t.Helper()
		var ok bool
		if err := pool.QueryRow(context.Background(),
			`SELECT pinned_at IS NOT NULL FROM channel_members WHERE channel_id=$1 AND user_id=$2`, ch, u).Scan(&ok); err != nil {
			t.Fatalf("read pin: %v", err)
		}
		return ok
	}

	// A plain subscriber pins their own copy. No authority over the channel is
	// needed — this is their list, not its settings.
	if got := pin(alice); got != 204 {
		t.Fatalf("subscriber pin: status = %d, want 204", got)
	}
	if !pinnedFor(alice) {
		t.Fatal("alice's pin did not stick")
	}
	// And it moved nobody else.
	if pinnedFor(owner) {
		t.Fatal("pinning for one member pinned it for another — the pin is per member")
	}

	// Idempotent: the button can be pressed twice.
	if got := pin(alice); got != 204 {
		t.Fatalf("re-pin: status = %d, want 204", got)
	}

	// Someone who is not a member cannot pin it at all.
	if got := pin(stranger); got != 403 {
		t.Fatalf("non-member pin: status = %d, want 403", got)
	}

	// Unpin is scoped to the caller.
	if got := unpin(alice); got != 204 {
		t.Fatalf("unpin: status = %d, want 204", got)
	}
	if pinnedFor(alice) {
		t.Fatal("unpin did not clear the pin")
	}

	// The list orders pinned first. Two channels, the older one pinned.
	var other uuid.UUID
	if err := pool.QueryRow(context.Background(),
		`INSERT INTO channels (owner_id, title, visibility) VALUES ($1,'Newer','private') RETURNING id`,
		owner).Scan(&other); err != nil {
		t.Fatalf("insert second channel: %v", err)
	}
	if _, err := pool.Exec(context.Background(),
		`INSERT INTO channel_members (channel_id, user_id, role) VALUES ($1,$2,'subscriber')`, other, alice); err != nil {
		t.Fatalf("join second: %v", err)
	}
	if got := pin(alice); got != 204 {
		t.Fatalf("pin first again: status = %d", got)
	}
	rows, err := d.St.Q.ListMyChannels(context.Background(), alice)
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(rows) < 2 || rows[0].ID != ch {
		t.Fatalf("pinned channel is not first in the list — ordering ignores pinned_at")
	}
}
