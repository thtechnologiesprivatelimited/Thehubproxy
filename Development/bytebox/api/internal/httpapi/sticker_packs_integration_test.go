//go:build integration

// Integration tests for the sticker pack catalogue.
//
// Two rules carry the feature. First, installing is a JOIN ROW, not a copy: a
// 40-sticker pack must cost one row per install, and uninstalling must not
// touch the pack itself or anyone else's copy of it. Second, a pack's stickers
// are readable by every signed-in user — the browse screen renders previews of
// packs you have NOT installed, so gating reads on installation would leave the
// shop showing broken images.
//
//	go test -tags=integration ./internal/httpapi/ -run TestStickerPack -count=1
package httpapi

import (
	"context"
	"encoding/json"
	"net/url"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/netsphereofficial-jpg/bytebox-api/internal/blobstore"
	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

func mkPack(t *testing.T, pool *pgxpool.Pool, slug, title string, files []uuid.UUID) uuid.UUID {
	t.Helper()
	var id uuid.UUID
	err := pool.QueryRow(context.Background(),
		`INSERT INTO sticker_packs (slug, title, author, licence) VALUES ($1,$2,'Test','CC0') RETURNING id`,
		slug, title).Scan(&id)
	if err != nil {
		t.Fatalf("insert pack: %v", err)
	}
	for i, f := range files {
		if _, err := pool.Exec(context.Background(),
			`INSERT INTO sticker_pack_items (pack_id, file_id, emoji, position) VALUES ($1,$2,'',$3)`,
			id, f, i); err != nil {
			t.Fatalf("insert pack item: %v", err)
		}
	}
	return id
}

func TestStickerPackInstallAndVisibility(t *testing.T) {
	d, pool := testDeps(t)

	curator := mkUser(t, pool, 1<<30)
	alice := mkUser(t, pool, 1<<30)
	bob := mkUser(t, pool, 1<<30)

	a := mkImage(t, pool, curator)
	b := mkImage(t, pool, curator)
	// Unique per run: slugs and titles are unique-constrained and the test
	// database is not reset between runs, so fixed names pass once and then
	// collide forever after.
	run := uuid.NewString()[:8]
	duckSlug, cherrySlug := "ducks-"+run, "cherries-"+run
	cherryTitle := "Hot Cherry " + run
	pack := mkPack(t, pool, duckSlug, "Duck "+run, []uuid.UUID{a, b})
	mkPack(t, pool, cherrySlug, cherryTitle, nil)

	listFor := func(actor uuid.UUID, q string) []map[string]any {
		t.Helper()
		path := "/v1/sticker-packs"
		if q != "" {
			// Escaped: a title with a space in it otherwise produces a request
			// line the test server parses as a malformed HTTP version.
			path += "?q=" + url.QueryEscape(q)
		}
		rec := call(t, d.handleListStickerPacks, actor, "GET", path, "", nil)
		if rec.Code != 200 {
			t.Fatalf("list packs: status = %d", rec.Code)
		}
		var out struct {
			Packs []map[string]any `json:"packs"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatalf("decode: %v", err)
		}
		return out.Packs
	}

	// The catalogue shows the packs to everyone, with counts and a preview.
	// Asserted by presence rather than by total count: other runs leave their
	// packs behind, and a test that demands an empty table tests the database's
	// history instead of this feature.
	packs := listFor(alice, "")
	var duck map[string]any
	for _, p := range packs {
		if p["slug"] == duckSlug {
			duck = p
		}
	}
	if duck == nil {
		t.Fatal("the Duck pack is missing from the catalogue")
	}
	if duck["item_count"].(float64) != 2 {
		t.Fatalf("item_count = %v, want 2", duck["item_count"])
	}
	if len(duck["preview"].([]any)) != 2 {
		t.Fatalf("preview has %d stickers, want 2 — the browse row draws these", len(duck["preview"].([]any)))
	}
	if duck["installed"].(bool) {
		t.Fatal("a pack nobody installed reports installed=true")
	}

	// Search is the same endpoint with a filter.
	if got := listFor(alice, cherryTitle); len(got) != 1 || got[0]["slug"] != cherrySlug {
		t.Fatalf("search for %q returned %d packs, want just that one", cherryTitle, len(got))
	}

	install := func(actor uuid.UUID) int {
		t.Helper()
		return call(t, d.handleInstallStickerPack, actor, "POST", "/v1/sticker-packs/"+pack.String()+"/install", "",
			map[string]string{"id": pack.String()}).Code
	}

	if got := install(alice); got != 200 {
		t.Fatalf("install: status = %d, want 200", got)
	}
	// Idempotent — the Add button can be double-tapped.
	if got := install(alice); got != 200 {
		t.Fatalf("re-install: status = %d, want 200", got)
	}
	var installs int
	if err := pool.QueryRow(context.Background(),
		`SELECT count(*) FROM user_sticker_packs WHERE pack_id=$1`, pack).Scan(&installs); err != nil {
		t.Fatalf("count installs: %v", err)
	}
	if installs != 1 {
		t.Fatalf("installs = %d after installing twice, want 1", installs)
	}

	// Installing copies nothing: the pack still holds exactly its own items.
	var items int
	if err := pool.QueryRow(context.Background(),
		`SELECT count(*) FROM sticker_pack_items WHERE pack_id=$1`, pack).Scan(&items); err != nil {
		t.Fatalf("count items: %v", err)
	}
	if items != 2 {
		t.Fatalf("pack items = %d after an install, want 2 — installing duplicated the pack", items)
	}

	// Alice sees it in her drawer; Bob does not.
	drawer := func(actor uuid.UUID) int {
		t.Helper()
		rec := call(t, d.handleListInstalledPackStickers, actor, "GET", "/v1/sticker-packs/installed", "", nil)
		if rec.Code != 200 {
			t.Fatalf("installed: status = %d", rec.Code)
		}
		var out struct {
			Packs []struct {
				Stickers []map[string]any `json:"stickers"`
			} `json:"packs"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatalf("decode: %v", err)
		}
		n := 0
		for _, p := range out.Packs {
			n += len(p.Stickers)
		}
		return n
	}
	if got := drawer(alice); got != 2 {
		t.Fatalf("alice's drawer holds %d stickers, want 2", got)
	}
	if got := drawer(bob); got != 0 {
		t.Fatalf("bob sees %d stickers from a pack he never installed", got)
	}

	// A pack's stickers are readable by anyone signed in, installed or not —
	// otherwise the browse preview renders as broken images.
	for _, u := range []struct {
		name string
		id   uuid.UUID
	}{{"an installer", alice}, {"a non-installer", bob}} {
		ok, err := d.St.Q.FileAccessibleByUser(context.Background(),
			db.FileAccessibleByUserParams{FileID: a, UserID: u.id})
		if err != nil {
			t.Fatalf("access check for %s: %v", u.name, err)
		}
		if !ok {
			t.Fatalf("%s cannot read a pack sticker — the catalogue preview would be blank", u.name)
		}
	}

	// Uninstall is scoped to the caller and leaves the pack intact.
	if got := call(t, d.handleUninstallStickerPack, alice, "DELETE", "/v1/sticker-packs/"+pack.String()+"/install", "",
		map[string]string{"id": pack.String()}).Code; got != 200 {
		t.Fatal("uninstall did not succeed")
	}
	if got := drawer(alice); got != 0 {
		t.Fatalf("alice still has %d pack stickers after removing the pack", got)
	}
	if err := pool.QueryRow(context.Background(),
		`SELECT count(*) FROM sticker_pack_items WHERE pack_id=$1`, pack).Scan(&items); err != nil {
		t.Fatalf("count items: %v", err)
	}
	if items != 2 {
		t.Fatalf("pack items = %d after an uninstall, want 2 — removing a pack deleted the pack itself", items)
	}

	// The catalogue serves its own bytes, because the vault's content route is
	// owner-scoped and these files belong to the system account. A local blob
	// store standing in for R2, with the object written where the blob row says
	// it is, so this exercises the real path rather than the lookup alone.
	blobs, err := blobstore.NewLocal(t.TempDir())
	if err != nil {
		t.Fatalf("blobstore: %v", err)
	}
	d.Blobs = blobs
	var key string
	if err := pool.QueryRow(context.Background(),
		`SELECT b.object_key FROM files f JOIN blobs b ON b.sha256 = f.blob_sha256 WHERE f.id=$1`, a).Scan(&key); err != nil {
		t.Fatalf("object key: %v", err)
	}
	if _, err := blobs.Put(context.Background(), key, strings.NewReader("sticker-bytes"), 13); err != nil {
		t.Fatalf("put: %v", err)
	}
	if rec := call(t, d.handleStickerContent, bob, "GET", "/v1/sticker-packs/sticker/"+a.String(), "",
		map[string]string{"fileId": a.String()}); rec.Code != 200 {
		t.Fatalf("a non-installer cannot fetch a pack sticker: status = %d — the shop would draw broken images", rec.Code)
	}
	// A file that is NOT in any pack must not be reachable through this route,
	// or it becomes a way to read anyone's vault by id.
	//
	// Its bytes are written to the blob store too. Without them the handler
	// 404s because the object is missing rather than because the file is
	// private, and the assertion passes with the authorization clause deleted —
	// which is exactly what it did on the first attempt.
	private := mkImage(t, pool, curator)
	var privKey string
	if err := pool.QueryRow(context.Background(),
		`SELECT b.object_key FROM files f JOIN blobs b ON b.sha256 = f.blob_sha256 WHERE f.id=$1`, private).Scan(&privKey); err != nil {
		t.Fatalf("private object key: %v", err)
	}
	if _, err := blobs.Put(context.Background(), privKey, strings.NewReader("private-bytes"), 13); err != nil {
		t.Fatalf("put private: %v", err)
	}
	if rec := call(t, d.handleStickerContent, bob, "GET", "/v1/sticker-packs/sticker/"+private.String(), "",
		map[string]string{"fileId": private.String()}); rec.Code != 404 {
		t.Fatalf("a file outside every pack was served: status = %d, want 404 — this route would be a way to read any vault by id", rec.Code)
	}

	// Unknown ids are 404, not 500.
	ghost := uuid.New().String()
	if got := call(t, d.handleInstallStickerPack, alice, "POST", "/v1/sticker-packs/"+ghost+"/install", "",
		map[string]string{"id": ghost}).Code; got != 404 {
		t.Fatalf("install unknown pack: status = %d, want 404", got)
	}
}
