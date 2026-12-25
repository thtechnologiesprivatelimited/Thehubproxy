//go:build integration

// Integration tests for the moderation store layer.
//
// These MUST run against a real Postgres. sqlc parses SQL statically (there is
// no `database:` block in sqlc.yaml), so a query that references a column that
// does not exist in the shape it expects, or an ON CONFLICT whose target cannot
// be inferred, compiles and vets clean and only fails when a human is waiting.
// Moderation is the surface where that matters most: a takedown that silently
// does nothing leaves reported content live.
//
// The optional-filter branches are the specific reason this is a Go test rather
// than a psql script -- psql's \bind sends every argument as text, so a literal
// NULL arrives as the four-character string "NULL" and the `IS NULL` branch is
// never actually exercised. Only real typed nil pointers test it.
//
//	createdb bb_moderation_test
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

func strp(s string) *string { return &s }
func boolp(b bool) *bool    { return &b }

// newReport inserts a report against targetUser and returns its id.
func newReport(t *testing.T, pool *pgxpool.Pool, reporter, targetUser uuid.UUID, reason string) uuid.UUID {
	t.Helper()
	var id uuid.UUID
	err := pool.QueryRow(context.Background(),
		`INSERT INTO user_reports (reporter_id, target_user_id, reason, details)
		 VALUES ($1, $2, $3, 'test details') RETURNING id`,
		reporter, targetUser, reason).Scan(&id)
	if err != nil {
		t.Fatalf("create report: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM user_reports WHERE id = $1`, id)
	})
	return id
}

// newFileWithShare creates a blob/file/share chain owned by owner.
func newFileWithShare(t *testing.T, pool *pgxpool.Pool, owner uuid.UUID) (uuid.UUID, string) {
	t.Helper()
	ctx := context.Background()
	sha := uuid.NewString()
	if _, err := pool.Exec(ctx,
		`INSERT INTO blobs (sha256, size_bytes, object_key, storage_backend, mime, refcount)
		 VALUES ($1, 10, $1, 'local', 'video/mp4', 1)`, sha); err != nil {
		t.Fatalf("create blob: %v", err)
	}
	fileID := uuid.New()
	if _, err := pool.Exec(ctx,
		`INSERT INTO files (id, owner_id, name, blob_sha256, size_bytes, kind, status)
		 VALUES ($1, $2, 'clip.mp4', $3, 10, 'video', 'ready')`, fileID, owner, sha); err != nil {
		t.Fatalf("create file: %v", err)
	}
	token := uuid.NewString()
	if _, err := pool.Exec(ctx,
		`INSERT INTO shares (owner_id, file_id, token, permission)
		 VALUES ($1, $2, $3, 'download')`, owner, fileID, token); err != nil {
		t.Fatalf("create share: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `DELETE FROM shares WHERE file_id = $1`, fileID)
		_, _ = pool.Exec(ctx, `DELETE FROM files WHERE id = $1`, fileID)
		_, _ = pool.Exec(ctx, `DELETE FROM blobs WHERE sha256 = $1`, sha)
	})
	return fileID, token
}

// TestReportTriage covers the queue read path and the status state machine,
// including that re-opening a resolved report clears resolved_at.
func TestReportTriage(t *testing.T) {
	pool := testPool(t)
	q := db.New(pool)
	ctx := context.Background()

	reporter := newUser(t, pool)
	target := newUser(t, pool)
	id := newReport(t, pool, reporter, target, "abuse")

	// Unfiltered list: every optional filter is a real nil pointer. This is the
	// path psql's \bind cannot express.
	rows, err := q.ListReportsAdmin(ctx, db.ListReportsAdminParams{Lim: 50, Off: 0})
	if err != nil {
		t.Fatalf("ListReportsAdmin (no filters): %v", err)
	}
	if !containsReport(rows, id) {
		t.Fatalf("unfiltered list did not return the new report")
	}

	// Hydration must resolve the reporter and target through the LEFT JOINs.
	var found db.ListReportsAdminRow
	for _, r := range rows {
		if r.ID == id {
			found = r
		}
	}
	if found.ReporterName == nil || found.TargetUserName == nil {
		t.Errorf("expected reporter and target hydrated, got reporter=%v target=%v",
			found.ReporterName, found.TargetUserName)
	}
	if found.Status != "open" {
		t.Errorf("new report status = %q, want open", found.Status)
	}

	// Each filter branch independently.
	byStatus, err := q.ListReportsAdmin(ctx, db.ListReportsAdminParams{Status: strp("open"), Lim: 50})
	if err != nil {
		t.Fatalf("ListReportsAdmin (status): %v", err)
	}
	if !containsReport(byStatus, id) {
		t.Errorf("status=open filter dropped an open report")
	}
	byKind, err := q.ListReportsAdmin(ctx, db.ListReportsAdminParams{Kind: strp("user"), Lim: 50})
	if err != nil {
		t.Fatalf("ListReportsAdmin (kind): %v", err)
	}
	if !containsReport(byKind, id) {
		t.Errorf("kind=user filter dropped a user-targeted report")
	}
	byChannelKind, err := q.ListReportsAdmin(ctx, db.ListReportsAdminParams{Kind: strp("channel"), Lim: 50})
	if err != nil {
		t.Fatalf("ListReportsAdmin (kind=channel): %v", err)
	}
	if containsReport(byChannelKind, id) {
		t.Errorf("kind=channel returned a report that has no target_channel_id")
	}
	if _, err := q.ListReportsAdmin(ctx, db.ListReportsAdminParams{Reason: strp("abu"), Lim: 50}); err != nil {
		t.Fatalf("ListReportsAdmin (reason): %v", err)
	}
	if _, err := q.CountReportsAdmin(ctx, db.CountReportsAdminParams{}); err != nil {
		t.Fatalf("CountReportsAdmin: %v", err)
	}
	if _, err := q.CountReportsByStatus(ctx); err != nil {
		t.Fatalf("CountReportsByStatus: %v", err)
	}

	// Detail read.
	if _, err := q.GetReportAdmin(ctx, id); err != nil {
		t.Fatalf("GetReportAdmin: %v", err)
	}

	// Resolving stamps resolved_at; re-opening must clear it, or a re-opened
	// report would render as already handled.
	if err := q.SetReportStatus(ctx, db.SetReportStatusParams{
		Status: "actioned", ResolutionNote: "channel removed", ResolvedBy: "break_glass", ID: id,
	}); err != nil {
		t.Fatalf("SetReportStatus(actioned): %v", err)
	}
	got, err := q.GetReportAdmin(ctx, id)
	if err != nil {
		t.Fatalf("GetReportAdmin after actioned: %v", err)
	}
	if got.Status != "actioned" || got.ResolvedAt == nil || got.ResolvedBy != "break_glass" {
		t.Errorf("after actioned: status=%q resolvedAt=%v by=%q", got.Status, got.ResolvedAt, got.ResolvedBy)
	}

	if err := q.SetReportStatus(ctx, db.SetReportStatusParams{Status: "open", ID: id}); err != nil {
		t.Fatalf("SetReportStatus(open): %v", err)
	}
	got, err = q.GetReportAdmin(ctx, id)
	if err != nil {
		t.Fatalf("GetReportAdmin after reopen: %v", err)
	}
	if got.Status != "open" || got.ResolvedAt != nil {
		t.Errorf("reopen did not clear resolved_at: status=%q resolvedAt=%v", got.Status, got.ResolvedAt)
	}

	if n, err := q.CountReportsAgainstUser(ctx, &target); err != nil {
		t.Fatalf("CountReportsAgainstUser: %v", err)
	} else if n != 1 {
		t.Errorf("CountReportsAgainstUser = %d, want 1", n)
	}
}

// TestReportStatusConstraint pins the CHECK: an unknown status must be rejected
// by the database, not silently stored.
func TestReportStatusConstraint(t *testing.T) {
	pool := testPool(t)
	q := db.New(pool)
	ctx := context.Background()

	reporter := newUser(t, pool)
	target := newUser(t, pool)
	id := newReport(t, pool, reporter, target, "abuse")

	err := q.SetReportStatus(ctx, db.SetReportStatusParams{Status: "banana", ID: id})
	if err == nil {
		t.Fatal("expected the status CHECK constraint to reject an unknown status")
	}
}

// TestFileTakedown is the load-bearing one: taking a file down must also kill
// its public share links, or the content stays streamable through
// /v1/shares/{token}/stream even though the file row is soft-deleted.
func TestFileTakedown(t *testing.T) {
	pool := testPool(t)
	q := db.New(pool)
	ctx := context.Background()

	owner := newUser(t, pool)
	fileID, token := newFileWithShare(t, pool, owner)

	td, err := q.CreateTakedown(ctx, db.CreateTakedownParams{
		TargetKind: "file", TargetID: fileID, OwnerID: &owner,
		Reason: "csam", Actor: "break_glass",
	})
	if err != nil {
		t.Fatalf("CreateTakedown: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `DELETE FROM content_takedowns WHERE id = $1`, td.ID)
	})

	if err := q.AdminSoftDeleteFile(ctx, fileID); err != nil {
		t.Fatalf("AdminSoftDeleteFile: %v", err)
	}
	if err := q.AdminRevokeSharesForFile(ctx, &fileID); err != nil {
		t.Fatalf("AdminRevokeSharesForFile: %v", err)
	}

	f, err := q.AdminGetFile(ctx, fileID)
	if err != nil {
		t.Fatalf("AdminGetFile: %v", err)
	}
	if f.DeletedAt == nil {
		t.Error("file was not soft-deleted by the takedown")
	}
	sh, err := q.AdminGetShareByToken(ctx, token)
	if err != nil {
		t.Fatalf("AdminGetShareByToken: %v", err)
	}
	if sh.RevokedAt == nil {
		t.Error("share link survived the file takedown -- content is still reachable")
	}

	// The active-takedown lookup is what every guard consults.
	if _, err := q.GetActiveTakedown(ctx, db.GetActiveTakedownParams{
		TargetKind: "file", TargetID: fileID,
	}); err != nil {
		t.Fatalf("GetActiveTakedown: %v", err)
	}

	// Reverting restores both sides.
	if err := q.RevertTakedown(ctx, db.RevertTakedownParams{RevertedBy: "break_glass", ID: td.ID}); err != nil {
		t.Fatalf("RevertTakedown: %v", err)
	}
	if err := q.AdminRestoreFile(ctx, fileID); err != nil {
		t.Fatalf("AdminRestoreFile: %v", err)
	}
	if err := q.AdminRestoreSharesForFile(ctx, db.AdminRestoreSharesForFileParams{
		FileID: &fileID, Since: td.CreatedAt,
	}); err != nil {
		t.Fatalf("AdminRestoreSharesForFile: %v", err)
	}
	f, _ = q.AdminGetFile(ctx, fileID)
	if f.DeletedAt != nil {
		t.Error("revert did not restore the file")
	}
	sh, _ = q.AdminGetShareByToken(ctx, token)
	if sh.RevokedAt != nil {
		t.Error("revert did not restore the share link")
	}

	// After reverting there must be no active takedown left.
	if _, err := q.GetActiveTakedown(ctx, db.GetActiveTakedownParams{
		TargetKind: "file", TargetID: fileID,
	}); err == nil {
		t.Error("GetActiveTakedown still returns a row after revert")
	}
}

// TestTakedownUniqueActive pins the partial unique index: two active takedowns
// for the same target must be impossible, so a double-submit cannot produce a
// second ledger row that a single revert would leave behind.
func TestTakedownUniqueActive(t *testing.T) {
	pool := testPool(t)
	q := db.New(pool)
	ctx := context.Background()

	owner := newUser(t, pool)
	target := uuid.New()

	td, err := q.CreateTakedown(ctx, db.CreateTakedownParams{
		TargetKind: "channel", TargetID: target, OwnerID: &owner, Reason: "spam", Actor: "a",
	})
	if err != nil {
		t.Fatalf("first CreateTakedown: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `DELETE FROM content_takedowns WHERE target_id = $1`, target)
	})

	if _, err := q.CreateTakedown(ctx, db.CreateTakedownParams{
		TargetKind: "channel", TargetID: target, OwnerID: &owner, Reason: "spam again", Actor: "a",
	}); err == nil {
		t.Fatal("expected idx_content_takedowns_active to reject a second active takedown")
	}

	// Once reverted, the same target can be taken down again -- history is kept.
	if err := q.RevertTakedown(ctx, db.RevertTakedownParams{RevertedBy: "a", ID: td.ID}); err != nil {
		t.Fatalf("RevertTakedown: %v", err)
	}
	if _, err := q.CreateTakedown(ctx, db.CreateTakedownParams{
		TargetKind: "channel", TargetID: target, OwnerID: &owner, Reason: "again", Actor: "a",
	}); err != nil {
		t.Fatalf("re-takedown after revert: %v", err)
	}
}

// TestTakedownListFilters exercises the ledger filters, including the nil
// (no-filter) path and both sides of the active boolean.
func TestTakedownListFilters(t *testing.T) {
	pool := testPool(t)
	q := db.New(pool)
	ctx := context.Background()

	owner := newUser(t, pool)
	target := uuid.New()
	td, err := q.CreateTakedown(ctx, db.CreateTakedownParams{
		TargetKind: "file", TargetID: target, OwnerID: &owner, Reason: "r", Actor: "a",
	})
	if err != nil {
		t.Fatalf("CreateTakedown: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `DELETE FROM content_takedowns WHERE id = $1`, td.ID)
	})

	all, err := q.ListTakedowns(ctx, db.ListTakedownsParams{Lim: 50})
	if err != nil {
		t.Fatalf("ListTakedowns (no filters): %v", err)
	}
	if !containsTakedown(all, td.ID) {
		t.Error("unfiltered ledger did not return the new takedown")
	}

	active, err := q.ListTakedowns(ctx, db.ListTakedownsParams{Active: boolp(true), Lim: 50})
	if err != nil {
		t.Fatalf("ListTakedowns (active=true): %v", err)
	}
	if !containsTakedown(active, td.ID) {
		t.Error("active=true dropped an un-reverted takedown")
	}

	reverted, err := q.ListTakedowns(ctx, db.ListTakedownsParams{Active: boolp(false), Lim: 50})
	if err != nil {
		t.Fatalf("ListTakedowns (active=false): %v", err)
	}
	if containsTakedown(reverted, td.ID) {
		t.Error("active=false returned an un-reverted takedown")
	}

	byKind, err := q.ListTakedowns(ctx, db.ListTakedownsParams{TargetKind: strp("file"), Lim: 50})
	if err != nil {
		t.Fatalf("ListTakedowns (kind): %v", err)
	}
	if !containsTakedown(byKind, td.ID) {
		t.Error("target_kind=file dropped a file takedown")
	}

	if _, err := q.CountTakedowns(ctx, db.CountTakedownsParams{}); err != nil {
		t.Fatalf("CountTakedowns: %v", err)
	}
	if _, err := q.GetTakedown(ctx, td.ID); err != nil {
		t.Fatalf("GetTakedown: %v", err)
	}
}

// TestAdminChannelQueries covers the platform channel console reads.
func TestAdminChannelQueries(t *testing.T) {
	pool := testPool(t)
	q := db.New(pool)
	ctx := context.Background()

	owner := newUser(t, pool)
	chID := uuid.New()
	handle := "h" + uuid.NewString()[:8]
	if _, err := pool.Exec(ctx,
		`INSERT INTO channels (id, owner_id, handle, title, visibility)
		 VALUES ($1, $2, $3, 'Console Test', 'public')`, chID, owner, handle); err != nil {
		t.Fatalf("create channel: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(ctx, `DELETE FROM channels WHERE id = $1`, chID)
	})

	if _, err := q.AdminListChannels(ctx, db.AdminListChannelsParams{Lim: 50}); err != nil {
		t.Fatalf("AdminListChannels (no filters): %v", err)
	}
	if _, err := q.AdminListChannels(ctx, db.AdminListChannelsParams{
		Visibility: strp("public"), Q: strp("Console"), Reported: boolp(false), Lim: 50,
	}); err != nil {
		t.Fatalf("AdminListChannels (filtered): %v", err)
	}
	if _, err := q.CountAdminChannels(ctx, db.CountAdminChannelsParams{Reported: boolp(true)}); err != nil {
		t.Fatalf("CountAdminChannels (reported): %v", err)
	}

	got, err := q.AdminGetChannel(ctx, chID)
	if err != nil {
		t.Fatalf("AdminGetChannel: %v", err)
	}
	if got.OwnerEmail == nil {
		t.Error("AdminGetChannel did not hydrate the owner")
	}

	if err := q.AdminSetChannelVisibility(ctx, db.AdminSetChannelVisibilityParams{
		ID: chID, Visibility: "private",
	}); err != nil {
		t.Fatalf("AdminSetChannelVisibility: %v", err)
	}
	got, _ = q.AdminGetChannel(ctx, chID)
	if got.Visibility != "private" {
		t.Errorf("visibility = %q, want private", got.Visibility)
	}

	if _, err := q.AdminListChannelPosts(ctx, db.AdminListChannelPostsParams{
		ChannelID: chID, Lim: 10,
	}); err != nil {
		t.Fatalf("AdminListChannelPosts: %v", err)
	}
	if _, err := q.CountReportsAgainstChannel(ctx, &chID); err != nil {
		t.Fatalf("CountReportsAgainstChannel: %v", err)
	}
}

func containsReport(rows []db.ListReportsAdminRow, id uuid.UUID) bool {
	for _, r := range rows {
		if r.ID == id {
			return true
		}
	}
	return false
}

func containsTakedown(rows []db.ListTakedownsRow, id uuid.UUID) bool {
	for _, r := range rows {
		if r.ID == id {
			return true
		}
	}
	return false
}
