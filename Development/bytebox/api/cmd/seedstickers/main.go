// Command seedstickers loads curated sticker packs from Google's Noto Emoji
// Animation set.
//
// Assets are Lottie JSON, not GIF. The same emoji is ~55 KB as Lottie and
// ~843 KB as a 512px GIF — sixteen times the bytes for a picture that then
// cannot scale. At four packs that is 6 MB against 98 MB, and every send would
// carry the difference over someone's mobile data.
//
// Noto Emoji Animation is Apache 2.0: free to use commercially, on condition of
// credit. The credit is written onto the pack row so it travels with the pack
// rather than living in a document that does not ship.
//
// Idempotent. Packs are keyed by slug and items are replaced wholesale, so
// re-running corrects a pack instead of duplicating it. Blobs are
// content-addressed, so a re-run re-uses what is already stored.
//
//	go run ./cmd/seedstickers -db "$DATABASE_URL" [-dry-run]
package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/netsphereofficial-jpg/bytebox-api/internal/blobstore"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/config"
	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

// systemOwner owns every seeded file. It already exists — seeding must not be
// in the business of creating accounts.
const systemOwner = "00000000-0000-0000-0000-0000000b0b00"

const (
	notoBase = "https://fonts.gstatic.com/s/e/notoemoji/latest/"
	author   = "Google Noto Emoji Animation"
	licence  = "Apache License 2.0"
)

// A pack: a title, and the emoji it contains as (codepoint, emoji) pairs. The
// codepoint is Noto's directory name; the emoji is what the sticker stands for,
// which is what search and suggestion will key on later.
type pack struct {
	slug  string
	title string
	items [][2]string
}

var packs = []pack{
	{"noto-smileys", "Smileys", [][2]string{
		{"1f600", "😀"}, {"1f603", "😃"}, {"1f604", "😄"}, {"1f601", "😁"},
		{"1f606", "😆"}, {"1f605", "😅"}, {"1f923", "🤣"}, {"1f602", "😂"},
		{"1f642", "🙂"}, {"1f609", "😉"}, {"1f60a", "😊"}, {"1f607", "😇"},
		{"1f970", "🥰"}, {"1f60d", "😍"}, {"1f618", "😘"}, {"1f61a", "😚"},
		{"1f60b", "😋"}, {"1f61c", "😜"}, {"1f92a", "🤪"}, {"1f60e", "😎"},
		{"1f973", "🥳"}, {"1f929", "🤩"}, {"1f914", "🤔"}, {"1f634", "😴"},
		{"1f622", "😢"}, {"1f62d", "😭"}, {"1f621", "😡"}, {"1f631", "😱"},
	}},
	{"noto-hands", "Hands and gestures", [][2]string{
		{"1f44d", "👍"}, {"1f44e", "👎"}, {"1f44f", "👏"}, {"1f64f", "🙏"},
		{"1f4aa", "💪"}, {"1f91d", "🤝"}, {"270c_fe0f", "✌️"}, {"1f44c", "👌"},
		{"1f44b", "👋"}, {"1f91f", "🤟"}, {"1f918", "🤘"}, {"1f595", "🖕"},
		{"1f440", "👀"}, {"1f9e0", "🧠"}, {"1f9b6", "🦶"}, {"1f450", "👐"},
	}},
	{"noto-hearts", "Hearts and love", [][2]string{
		{"2764_fe0f", "❤️"}, {"1f9e1", "🧡"}, {"1f49b", "💛"}, {"1f49a", "💚"},
		{"1f499", "💙"}, {"1f49c", "💜"}, {"1f5a4", "🖤"}, {"1f90d", "🤍"},
		{"1f494", "💔"}, {"1f495", "💕"}, {"1f496", "💖"}, {"1f498", "💘"},
		{"1f49d", "💝"}, {"1f48b", "💋"}, {"1f493", "💓"}, {"2763_fe0f", "❣️"},
	}},
	{"noto-celebrate", "Celebration", [][2]string{
		{"1f389", "🎉"}, {"1f38a", "🎊"}, {"1f381", "🎁"}, {"1f382", "🎂"},
		{"1f388", "🎈"}, {"2728", "✨"}, {"1f525", "🔥"}, {"26a1", "⚡"},
		// Noto animates ⭐ but not ☀️ — the sun has no lottie.json at any spelling.
		{"1f31f", "🌟"}, {"2b50", "⭐"}, {"1f308", "🌈"}, {"2615", "☕"},
		{"1f355", "🍕"}, {"1f37b", "🍻"}, {"1f947", "🥇"}, {"1f680", "🚀"},
	}},
}

func main() {
	dsn := flag.String("db", os.Getenv("DATABASE_URL"), "postgres connection string")
	dry := flag.Bool("dry-run", false, "download and report, write nothing")
	flag.Parse()
	if *dsn == "" {
		log.Fatal("set -db or DATABASE_URL")
	}

	ctx := context.Background()
	pool, err := pgxpool.New(ctx, *dsn)
	if err != nil {
		log.Fatalf("connect: %v", err)
	}
	defer pool.Close()
	q := db.New(pool)

	cfg, err := config.Load(ctx)
	if err != nil {
		log.Fatalf("config: %v", err)
	}
	// Same switch the API makes, so seeded blobs land where served blobs are
	// looked for. Guessing the backend here would write to the wrong place and
	// only show up as broken stickers.
	var blobs blobstore.Store
	switch cfg.StorageBackend {
	case "local":
		blobs, err = blobstore.NewLocal(cfg.DataDir)
	case "s3":
		blobs, err = blobstore.NewS3(cfg.S3Endpoint, cfg.S3Region, cfg.S3Bucket, cfg.S3AccessKey, cfg.S3SecretKey)
	default:
		log.Fatalf("unsupported STORAGE_BACKEND %q", cfg.StorageBackend)
	}
	if err != nil {
		log.Fatalf("blobstore: %v", err)
	}

	owner := uuid.MustParse(systemOwner)
	client := &http.Client{Timeout: 60 * time.Second}
	var total int64

	for _, p := range packs {
		fileIDs := make([]uuid.UUID, 0, len(p.items))
		emojis := make([]string, 0, len(p.items))
		seen := map[string]bool{}
		for _, it := range p.items {
			cp, emoji := it[0], it[1]
			// A pack listing the same emoji twice is a typo, and the position
			// unique constraint would only surface it halfway through a write.
			if seen[cp] {
				log.Printf("  %-12s skipped, already in this pack", cp)
				continue
			}
			seen[cp] = true

			body, err := fetch(client, notoBase+cp+"/lottie.json")
			if err != nil {
				log.Printf("  %-12s SKIPPED: %v", cp, err)
				continue
			}
			total += int64(len(body))
			if *dry {
				log.Printf("  %-12s %s %6.1f KB", cp, emoji, float64(len(body))/1024)
				continue
			}
			fid, err := storeSticker(ctx, q, blobs, owner, cp, emoji, body)
			if err != nil {
				log.Printf("  %-12s FAILED: %v", cp, err)
				continue
			}
			fileIDs = append(fileIDs, fid)
			emojis = append(emojis, emoji)
		}

		if *dry {
			log.Printf("%s: %d stickers", p.title, len(p.items))
			continue
		}
		packID, err := upsertPack(ctx, pool, p.slug, p.title)
		if err != nil {
			log.Fatalf("pack %s: %v", p.slug, err)
		}
		// Replace the items rather than appending: a re-run should leave the
		// pack as the definition says it is, not as the union of every run.
		if _, err := pool.Exec(ctx, `DELETE FROM sticker_pack_items WHERE pack_id=$1`, packID); err != nil {
			log.Fatalf("clear pack %s: %v", p.slug, err)
		}
		for i, fid := range fileIDs {
			if _, err := pool.Exec(ctx,
				`INSERT INTO sticker_pack_items (pack_id, file_id, emoji, position) VALUES ($1,$2,$3,$4)`,
				packID, fid, emojis[i], i); err != nil {
				log.Fatalf("item %d of %s: %v", i, p.slug, err)
			}
		}
		log.Printf("%-18s %2d stickers", p.title, len(fileIDs))
	}
	fmt.Printf("total downloaded: %.1f MB\n", float64(total)/1024/1024)
}

func fetch(c *http.Client, url string) ([]byte, error) {
	res, err := c.Get(url)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return nil, fmt.Errorf("http %d", res.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if err != nil {
		return nil, err
	}
	if len(b) == 0 {
		return nil, fmt.Errorf("empty body")
	}
	return b, nil
}

// storeSticker puts the bytes in the blob store (if not already there) and
// creates the owning file row, mirroring what an upload does.
func storeSticker(ctx context.Context, q *db.Queries, blobs blobstore.Store, owner uuid.UUID, cp, emoji string, body []byte) (uuid.UUID, error) {
	sum := sha256.Sum256(body)
	sha := hex.EncodeToString(sum[:])
	size := int64(len(body))

	if _, err := q.GetBlob(ctx, sha); err == nil {
		_ = q.IncrementBlobRefcount(ctx, sha)
	} else {
		key := "blobs/" + sha
		if _, err := blobs.Put(ctx, key, strings.NewReader(string(body)), size); err != nil {
			return uuid.Nil, fmt.Errorf("put blob: %w", err)
		}
		if _, err := q.CreateBlob(ctx, db.CreateBlobParams{
			Sha256: sha, SizeBytes: size, ObjectKey: key,
			StorageBackend: blobs.Backend(), Mime: "application/json",
		}); err != nil {
			return uuid.Nil, fmt.Errorf("create blob: %w", err)
		}
	}

	// The same emoji can appear in more than one pack, and the file for it is
	// the same file — reuse it rather than storing a second row per pack.
	if f, err := q.GetUserFileByBlob(ctx, db.GetUserFileByBlobParams{OwnerID: owner, BlobSha256: &sha}); err == nil {
		return f.ID, nil
	}
	f, err := q.CreateFile(ctx, db.CreateFileParams{
		OwnerID: owner, Name: cp + ".json", BlobSha256: &sha,
		SizeBytes: size, Kind: "image", Status: "ready",
	})
	if err != nil {
		return uuid.Nil, fmt.Errorf("create file: %w", err)
	}
	return f.ID, nil
}

func upsertPack(ctx context.Context, pool *pgxpool.Pool, slug, title string) (uuid.UUID, error) {
	var id uuid.UUID
	err := pool.QueryRow(ctx,
		`INSERT INTO sticker_packs (slug, title, author, licence) VALUES ($1,$2,$3,$4)
		 ON CONFLICT (slug) DO UPDATE SET title=EXCLUDED.title, author=EXCLUDED.author, licence=EXCLUDED.licence
		 RETURNING id`,
		slug, title, author, licence).Scan(&id)
	return id, err
}
