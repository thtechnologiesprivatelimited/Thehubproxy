//go:build integration

// Integration tests for story visibility (migration 0052) and for the
// attachment queries that gained files.duration_s.
//
// These MUST run against a real Postgres. sqlc parses SQL statically, so a
// query whose column list has drifted from the struct it scans into compiles
// and vets clean; and story_visible_to() is a database function that Go never
// executes at build time at all. The failure mode here is not a crash — it is a
// story being handed to someone who should not see it, which no unit test in
// this repo would notice.
//
//	createdb bb_stories_test
//	goose -dir migrations postgres "$BB_TEST_DATABASE_URL" up
//	go test -tags=integration ./internal/store/... -count=1
package store_test

import (
	"context"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// storyUser inserts a throwaway user. Separate from newUser (billing) because
// that one requires an email and these fixtures do not care.
func storyUser(t *testing.T, pool *pgxpool.Pool, name string) uuid.UUID {
	t.Helper()
	id := uuid.New()
	if _, err := pool.Exec(context.Background(),
		`INSERT INTO users (id, display_name) VALUES ($1, $2)`, id, name); err != nil {
		t.Fatalf("create user %s: %v", name, err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(context.Background(), `DELETE FROM users WHERE id = $1`, id) })
	return id
}

func storyChannel(t *testing.T, pool *pgxpool.Pool, owner uuid.UUID, visibility string) uuid.UUID {
	t.Helper()
	id := uuid.New()
	if _, err := pool.Exec(context.Background(),
		`INSERT INTO channels (id, owner_id, title, visibility) VALUES ($1, $2, 'T', $3)`,
		id, owner, visibility); err != nil {
		t.Fatalf("create channel: %v", err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(context.Background(), `DELETE FROM channels WHERE id = $1`, id) })
	return id
}

// visible calls the database function directly — the single source of truth that
// both ListVisibleStories and StoryVisibleTo delegate to.
func visible(t *testing.T, pool *pgxpool.Pool, author uuid.UUID, ch, conv *uuid.UUID, audience string, viewer uuid.UUID) bool {
	t.Helper()
	var ok bool
	if err := pool.QueryRow(context.Background(),
		`SELECT story_visible_to($1, $2, $3, $4, $5)`, author, ch, conv, audience, viewer).Scan(&ok); err != nil {
		t.Fatalf("story_visible_to: %v", err)
	}
	return ok
}

func TestStoryVisibilityAcrossSurfaces(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	q := db.New(pool)

	author := storyUser(t, pool, "author")
	stranger := storyUser(t, pool, "stranger")
	subscriber := storyUser(t, pool, "subscriber")

	pubCh := storyChannel(t, pool, author, "public")
	privCh := storyChannel(t, pool, author, "private")
	for _, ch := range []uuid.UUID{pubCh, privCh} {
		if _, err := pool.Exec(ctx,
			`INSERT INTO channel_members (channel_id, user_id, role) VALUES ($1, $2, 'subscriber')`,
			ch, subscriber); err != nil {
			t.Fatalf("subscribe: %v", err)
		}
	}

	cases := []struct {
		name     string
		ch, conv *uuid.UUID
		audience string
		viewer   uuid.UUID
		want     bool
	}{
		{"own story always visible", nil, nil, "contacts", author, true},
		{"contacts story hidden from stranger", nil, nil, "contacts", stranger, false},
		{"public story visible to stranger", nil, nil, "public", stranger, true},
		{"channel members story: subscriber", &pubCh, nil, "members", subscriber, true},
		{"channel members story: stranger blocked", &pubCh, nil, "members", stranger, false},
		{"public channel + public story: open", &pubCh, nil, "public", stranger, true},
		// The load-bearing one: a private channel has no outward audience, and
		// the check is made on READ, so making a channel private withdraws
		// stories that were already posted as public.
		{"PRIVATE channel + public story: blocked", &privCh, nil, "public", stranger, false},
		{"private channel: subscriber still sees", &privCh, nil, "public", subscriber, true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := visible(t, pool, author, c.ch, c.conv, c.audience, c.viewer); got != c.want {
				t.Fatalf("story_visible_to = %v, want %v", got, c.want)
			}
		})
	}

	// The feed query must execute and scan — this is what static parsing cannot
	// prove after adding audience/channel_id/conversation_id/channel_title.
	if _, err := q.ListVisibleStories(ctx, subscriber); err != nil {
		t.Fatalf("ListVisibleStories: %v", err)
	}
}

// TestGroupStoryCannotEscapeTheGroup pins the privacy rule that has no UI toggle:
// a group story is members-only, and the SCHEMA refuses any other audience, so a
// future handler bug cannot widen it.
func TestGroupStoryCannotEscapeTheGroup(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()

	author := storyUser(t, pool, "author")
	convID := uuid.New()
	if _, err := pool.Exec(ctx, `INSERT INTO conversations (id, kind) VALUES ($1, 'group')`, convID); err != nil {
		t.Fatalf("create conversation: %v", err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(ctx, `DELETE FROM conversations WHERE id = $1`, convID) })

	_, err := pool.Exec(ctx,
		`INSERT INTO stories (author_id, kind, expires_at, audience, conversation_id)
		 VALUES ($1, 'image', now() + interval '1 hour', 'public', $2)`, author, convID)
	if err == nil {
		t.Fatal("a group story was stored as public — group content can leak")
	}

	// Both surfaces at once would make the visibility predicate ambiguous.
	chID := storyChannel(t, pool, author, "public")
	if _, err := pool.Exec(ctx,
		`INSERT INTO stories (author_id, kind, expires_at, audience, channel_id, conversation_id)
		 VALUES ($1, 'image', now() + interval '1 hour', 'members', $2, $3)`, author, chID, convID); err == nil {
		t.Fatal("a story was stored on two surfaces at once")
	}
}

// TestAttachmentQueriesReturnDuration executes each query that gained
// files.duration_s. A column added to the SELECT without the generated struct
// agreeing fails here and nowhere else.
func TestAttachmentQueriesReturnDuration(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	q := db.New(pool)

	author := storyUser(t, pool, "author")
	convID := uuid.New()
	if _, err := pool.Exec(ctx, `INSERT INTO conversations (id, kind) VALUES ($1, 'group')`, convID); err != nil {
		t.Fatalf("create conversation: %v", err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(ctx, `DELETE FROM conversations WHERE id = $1`, convID) })
	chID := storyChannel(t, pool, author, "public")

	kinds := []string{"video", "image"}
	msgID, postID := uuid.New(), uuid.New()

	if _, err := q.ListMessageAttachments(ctx, msgID); err != nil {
		t.Fatalf("ListMessageAttachments: %v", err)
	}
	if _, err := q.ListMessageAttachmentsBatch(ctx, []uuid.UUID{msgID}); err != nil {
		t.Fatalf("ListMessageAttachmentsBatch: %v", err)
	}
	if _, err := q.ListChannelPostAttachments(ctx, postID); err != nil {
		t.Fatalf("ListChannelPostAttachments: %v", err)
	}
	if _, err := q.ListChannelPostAttachmentsBatch(ctx, []uuid.UUID{postID}); err != nil {
		t.Fatalf("ListChannelPostAttachmentsBatch: %v", err)
	}
	if _, err := q.ListChannelSharedFiles(ctx, db.ListChannelSharedFilesParams{ChannelID: chID, Kinds: kinds}); err != nil {
		t.Fatalf("ListChannelSharedFiles: %v", err)
	}
	if _, err := q.ListConversationSharedFiles(ctx, db.ListConversationSharedFilesParams{ConversationID: convID, Kinds: kinds}); err != nil {
		t.Fatalf("ListConversationSharedFiles: %v", err)
	}
}
