//go:build integration

// Integration tests for the pinned-chat plan cap (BUG_046).
//
// The rule the client chose is "extras go read-only on downgrade": a user who
// drops from Premium to Free KEEPS the pins they set while paying, can unpin
// them, and simply cannot add more until they are back under the cap. The
// failure this guards against is the tempting alternative — trimming to fit —
// which destroys an arrangement the user built and paid for, with no undo.
//
//	go test -tags=integration ./internal/httpapi/ -run TestPinLimit -count=1
package httpapi

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/netsphereofficial-jpg/bytebox-api/internal/auth"
)

// withURLParam attaches a chi route param, which urlID() reads. Calling a
// handler without it makes every {id} lookup fail in a way that looks like a
// permission error.
func withURLParam(r *http.Request, key, val string) *http.Request {
	rctx := chi.NewRouteContext()
	rctx.URLParams.Add(key, val)
	return r.WithContext(context.WithValue(r.Context(), chi.RouteCtxKey, rctx))
}

// pinChat drives the real handler through the real auth middleware.
func pinChat(t *testing.T, d *Deps, actor, conv uuid.UUID, pin bool) *httptest.ResponseRecorder {
	t.Helper()
	m := auth.NewManager("test-secret-not-a-real-key", "bytebox-test", time.Minute, time.Hour)
	tok, _, err := m.IssueAccess(actor, "user")
	if err != nil {
		t.Fatalf("issue token: %v", err)
	}
	r := httptest.NewRequest("POST", "/v1/conversations/"+conv.String()+"/pin", nil)
	r.Header.Set("Authorization", "Bearer "+tok)
	r = withURLParam(r, "id", conv.String())
	rec := httptest.NewRecorder()
	h := d.handlePinConversation
	if !pin {
		h = d.handleUnpinConversation
	}
	m.Authed(http.HandlerFunc(h)).ServeHTTP(rec, r)
	return rec
}

// mkGroupWith creates a conversation the user is a member of.
func mkGroupWith(t *testing.T, pool *pgxpool.Pool, uid uuid.UUID) uuid.UUID {
	t.Helper()
	id := uuid.New()
	ctx := context.Background()
	if _, err := pool.Exec(ctx, `INSERT INTO conversations (id, kind) VALUES ($1, 'group')`, id); err != nil {
		t.Fatalf("create conversation: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO conversation_members (conversation_id, user_id) VALUES ($1, $2)`, id, uid); err != nil {
		t.Fatalf("add member: %v", err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(ctx, `DELETE FROM conversations WHERE id = $1`, id) })
	return id
}

func pinnedCount(t *testing.T, pool *pgxpool.Pool, uid uuid.UUID) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(context.Background(),
		`SELECT count(*) FROM conversation_members WHERE user_id = $1 AND pinned_at IS NOT NULL`, uid).Scan(&n); err != nil {
		t.Fatalf("count pins: %v", err)
	}
	return n
}

func setPlan(t *testing.T, pool *pgxpool.Pool, uid uuid.UUID, plan string) {
	t.Helper()
	if _, err := pool.Exec(context.Background(), `UPDATE users SET plan = $2 WHERE id = $1`, uid, plan); err != nil {
		t.Fatalf("set plan: %v", err)
	}
}

func TestPinLimitFreeTier(t *testing.T) {
	d, pool := testDeps(t)
	uid := mkUser(t, pool, 1<<30) // defaults to the free plan

	convs := make([]uuid.UUID, 6)
	for i := range convs {
		convs[i] = mkGroupWith(t, pool, uid)
	}

	for i := 0; i < 5; i++ {
		if rec := pinChat(t, d, uid, convs[i], true); rec.Code != 204 {
			t.Fatalf("pin %d: status = %d body=%s", i+1, rec.Code, rec.Body.String())
		}
	}
	rec := pinChat(t, d, uid, convs[5], true)
	if rec.Code != 409 {
		t.Fatalf("6th pin status = %d, want 409 body=%s", rec.Code, rec.Body.String())
	}
	if got := pinnedCount(t, pool, uid); got != 5 {
		t.Fatalf("pinned count = %d, want 5", got)
	}

	// Re-pinning an already-pinned chat at exactly the cap must not be refused —
	// the count excludes the target, so this is idempotent rather than a
	// spurious "limit reached" on a no-op.
	if rec := pinChat(t, d, uid, convs[0], true); rec.Code != 204 {
		t.Fatalf("re-pin at cap: status = %d body=%s", rec.Code, rec.Body.String())
	}

	// Unpin frees a slot.
	if rec := pinChat(t, d, uid, convs[0], false); rec.Code != 204 {
		t.Fatalf("unpin: status = %d", rec.Code)
	}
	if rec := pinChat(t, d, uid, convs[5], true); rec.Code != 204 {
		t.Fatalf("pin after unpin: status = %d body=%s", rec.Code, rec.Body.String())
	}
}

func TestPinLimitPremiumAndDowngradeKeepsPins(t *testing.T) {
	d, pool := testDeps(t)
	uid := mkUser(t, pool, 1<<30)
	setPlan(t, pool, uid, "premium")

	convs := make([]uuid.UUID, 11)
	for i := range convs {
		convs[i] = mkGroupWith(t, pool, uid)
	}

	for i := 0; i < 10; i++ {
		if rec := pinChat(t, d, uid, convs[i], true); rec.Code != 204 {
			t.Fatalf("premium pin %d: status = %d body=%s", i+1, rec.Code, rec.Body.String())
		}
	}
	if rec := pinChat(t, d, uid, convs[10], true); rec.Code != 409 {
		t.Fatalf("11th pin status = %d, want 409", rec.Code)
	}

	// ── Downgrade ──────────────────────────────────────────────────────────
	setPlan(t, pool, uid, "free")

	// The ten pins the user set while paying must SURVIVE. Nothing trims them.
	if got := pinnedCount(t, pool, uid); got != 10 {
		t.Fatalf("after downgrade pinned count = %d, want 10 kept read-only", got)
	}
	// Over the free cap, so no new pins.
	if rec := pinChat(t, d, uid, convs[10], true); rec.Code != 409 {
		t.Fatalf("pin while over cap: status = %d, want 409", rec.Code)
	}
	// But unpinning still works — that is the user's route back under the cap.
	if rec := pinChat(t, d, uid, convs[0], false); rec.Code != 204 {
		t.Fatalf("unpin while over cap: status = %d — a downgraded user would be stuck", rec.Code)
	}
	if got := pinnedCount(t, pool, uid); got != 9 {
		t.Fatalf("pinned count after unpin = %d, want 9", got)
	}

	// Still over the free cap of 5, so still refused.
	if rec := pinChat(t, d, uid, convs[10], true); rec.Code != 409 {
		t.Fatalf("pin at 9/5: status = %d, want 409", rec.Code)
	}
}
