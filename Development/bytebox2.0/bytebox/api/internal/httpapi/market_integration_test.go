//go:build integration

// Integration tests for the marketplace money path.
//
// These run the REAL transactions (purchaseItem, applyCoinEvent,
// createWithdrawal, the admin reject handler) against a real Postgres --
// sqlc's static parse cannot validate ON CONFLICT inference, lock behaviour or
// the ledger==balance invariant, and those are exactly what money bugs look
// like.
//
//	createdb bb_market_test
//	goose -dir migrations postgres "$BB_TEST_DATABASE_URL" up
//	go test -tags=integration ./internal/httpapi/... -count=1
package httpapi

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"io"
	"log/slog"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/netsphereofficial-jpg/bytebox-api/internal/revenuecat"
	"github.com/redis/go-redis/v9"

	"github.com/netsphereofficial-jpg/bytebox-api/internal/realtime"
	"github.com/netsphereofficial-jpg/bytebox-api/internal/store"
	db "github.com/netsphereofficial-jpg/bytebox-api/internal/store/gen"
)

func testDeps(t *testing.T) (*Deps, *pgxpool.Pool) {
	t.Helper()
	url := os.Getenv("BB_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("BB_TEST_DATABASE_URL unset")
	}
	pool, err := pgxpool.New(context.Background(), url)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(pool.Close)
	// A real Hub over the local Redis. handleSendMessage publishes to it, and a
	// nil RT is a nil-pointer panic rather than a skipped notification — so any
	// test that goes through a send path needs one.
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	return &Deps{
		St:  store.New(pool),
		Log: log,
		RT:  realtime.NewHub(context.Background(), redis.NewClient(&redis.Options{Addr: valkeyAddrForTests()}), log),
	}, pool
}

func mkUser(t *testing.T, pool *pgxpool.Pool, quota int64) uuid.UUID {
	t.Helper()
	id := uuid.New()
	_, err := pool.Exec(context.Background(),
		`INSERT INTO users (id, email, plan, quota_bytes) VALUES ($1, $2, 'free', $3)`,
		id, id.String()+"@test.local", quota)
	if err != nil {
		t.Fatalf("create user: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM users WHERE id = $1`, id)
		// blobs are not FK'd to users; sweep any test blobs left at refcount 0.
	})
	return id
}

func mkFile(t *testing.T, pool *pgxpool.Pool, owner uuid.UUID, folder *uuid.UUID, name string, size int64) uuid.UUID {
	t.Helper()
	raw := make([]byte, 32)
	_, _ = rand.Read(raw)
	sha := hex.EncodeToString(raw)
	ctx := context.Background()
	if _, err := pool.Exec(ctx,
		`INSERT INTO blobs (sha256, size_bytes, object_key, refcount) VALUES ($1, $2, $3, 1)`,
		sha, size, "test/"+sha); err != nil {
		t.Fatalf("create blob: %v", err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(ctx, `DELETE FROM blobs WHERE sha256 = $1`, sha) })
	var id uuid.UUID
	if err := pool.QueryRow(ctx,
		`INSERT INTO files (owner_id, folder_id, name, blob_sha256, size_bytes, kind, status)
		 VALUES ($1, $2, $3, $4, $5, 'doc', 'ready') RETURNING id`,
		owner, folder, name, sha, size).Scan(&id); err != nil {
		t.Fatalf("create file: %v", err)
	}
	return id
}

func mkFolder(t *testing.T, pool *pgxpool.Pool, owner uuid.UUID, parent *uuid.UUID, name string) uuid.UUID {
	t.Helper()
	var id uuid.UUID
	if err := pool.QueryRow(context.Background(),
		`INSERT INTO folders (owner_id, parent_id, name) VALUES ($1, $2, $3) RETURNING id`,
		owner, parent, name).Scan(&id); err != nil {
		t.Fatalf("create folder: %v", err)
	}
	return id
}

func mkStoreWithItem(t *testing.T, d *Deps, pool *pgxpool.Pool, seller uuid.UUID,
	fileID, folderID *uuid.UUID, price int64) db.GetStoreItemRow {
	t.Helper()
	ctx := context.Background()
	s, err := d.St.Q.CreateStore(ctx, db.CreateStoreParams{
		OwnerID: seller, Token: randomToken(16), Name: "Test Store", Description: "",
	})
	if err != nil {
		t.Fatalf("create store: %v", err)
	}
	it, err := d.St.Q.CreateStoreItem(ctx, db.CreateStoreItemParams{
		StoreID: s.ID, FileID: fileID, FolderID: folderID,
		Title: "Test Item", Description: "", PriceCoins: price,
	})
	if err != nil {
		t.Fatalf("create item: %v", err)
	}
	row, err := d.St.Q.GetStoreItem(ctx, it.ID)
	if err != nil {
		t.Fatalf("get item: %v", err)
	}
	return row
}

// creditPack pushes a NON_RENEWING_PURCHASE through the REAL coin rail.
func creditPack(t *testing.T, d *Deps, uid uuid.UUID, product, txid string) string {
	t.Helper()
	status, err := d.applyCoinEvent(context.Background(), revenuecat.Event{
		ID: "evt-" + txid, Type: "NON_RENEWING_PURCHASE",
		AppUserID: uid.String(), ProductID: product, TransactionID: txid,
	}, revenuecat.CoinCredit)
	if err != nil {
		t.Fatalf("credit pack: %v", err)
	}
	if status != "coins_credited" && status != "duplicate_transaction" {
		t.Fatalf("credit pack status = %s", status)
	}
	return status
}

func balanceOf(t *testing.T, d *Deps, uid uuid.UUID) int64 {
	t.Helper()
	w, err := d.St.Q.GetWallet(context.Background(), uid)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return 0 // wallet is created lazily; absence means zero
		}
		t.Fatalf("get wallet: %v", err)
	}
	return w.Balance
}

// ledgerInvariant asserts SUM(coin_ledger.delta) == wallets.balance.
func ledgerInvariant(t *testing.T, pool *pgxpool.Pool, uid uuid.UUID) {
	t.Helper()
	var sumReal, bal, sumBonus, bonus int64
	if err := pool.QueryRow(context.Background(),
		`SELECT COALESCE((SELECT SUM(delta) FROM coin_ledger WHERE user_id = $1 AND bucket = 'real'), 0),
		        COALESCE((SELECT balance FROM wallets WHERE user_id = $1), 0),
		        COALESCE((SELECT SUM(delta) FROM coin_ledger WHERE user_id = $1 AND bucket = 'bonus'), 0),
		        COALESCE((SELECT bonus_balance FROM wallets WHERE user_id = $1), 0)`,
		uid).Scan(&sumReal, &bal, &sumBonus, &bonus); err != nil {
		t.Fatalf("invariant query: %v", err)
	}
	if sumReal != bal {
		t.Fatalf("REAL ledger invariant broken for %s: SUM=%d balance=%d", uid, sumReal, bal)
	}
	if sumBonus != bonus {
		t.Fatalf("BONUS ledger invariant broken for %s: SUM=%d bonus_balance=%d", uid, sumBonus, bonus)
	}
}

func TestPurchaseHappyPathSplitAndDelivery(t *testing.T) {
	d, pool := testDeps(t)
	ctx := context.Background()

	seller := mkUser(t, pool, 1<<40)
	buyer := mkUser(t, pool, 1<<40)
	fileID := mkFile(t, pool, seller, nil, "product.pdf", 1234)
	item := mkStoreWithItem(t, d, pool, seller, &fileID, nil, 300)

	if st := creditPack(t, d, buyer, "bytebox_coins_500", "GPA.happy-1"); st != "coins_credited" {
		t.Fatalf("credit status = %s", st)
	}

	res, err := d.purchaseItem(ctx, buyer, item)
	if err != nil {
		t.Fatalf("purchase: %v", err)
	}
	if res.order.SellerCoins != 210 || res.order.FeeCoins != 90 {
		t.Errorf("split = %d/%d, want 210/90", res.order.SellerCoins, res.order.FeeCoins)
	}
	if got := balanceOf(t, d, buyer); got != 200 {
		t.Errorf("buyer balance = %d, want 200", got)
	}
	if got := balanceOf(t, d, seller); got != 210 {
		t.Errorf("seller balance = %d, want 210", got)
	}
	ledgerInvariant(t, pool, buyer)
	ledgerInvariant(t, pool, seller)

	// Delivery: one clone inside the buyer's Purchases root, refcount bumped.
	if len(res.fileIDs) != 1 {
		t.Fatalf("delivered %d files, want 1", len(res.fileIDs))
	}
	var folderName string
	var refcount int64
	if err := pool.QueryRow(ctx,
		`SELECT fo.name, b.refcount FROM files f
		 JOIN folders fo ON fo.id = f.folder_id
		 JOIN blobs b ON b.sha256 = f.blob_sha256
		 WHERE f.id = $1 AND f.owner_id = $2`,
		res.fileIDs[0], buyer).Scan(&folderName, &refcount); err != nil {
		t.Fatalf("delivered file lookup: %v", err)
	}
	if folderName != purchasesRootName {
		t.Errorf("delivered into %q, want %q", folderName, purchasesRootName)
	}
	if refcount != 2 {
		t.Errorf("blob refcount = %d, want 2 (seller + buyer)", refcount)
	}
	var used int64
	_ = pool.QueryRow(ctx, `SELECT used_bytes FROM users WHERE id = $1`, buyer).Scan(&used)
	if used != 1234 {
		t.Errorf("buyer used_bytes = %d, want 1234", used)
	}

	// Second purchase of the same item must fail on the unique index -- with
	// enough balance, so the money check cannot mask it.
	creditPack(t, d, buyer, "bytebox_coins_500", "GPA.happy-2")
	if _, err := d.purchaseItem(ctx, buyer, item); !errors.Is(err, errAlreadyPurchased) {
		t.Errorf("repurchase err = %v, want errAlreadyPurchased", err)
	}
	ledgerInvariant(t, pool, buyer)
}

func TestPurchaseRaceOnlyOneWins(t *testing.T) {
	d, pool := testDeps(t)
	ctx := context.Background()

	seller := mkUser(t, pool, 1<<40)
	buyer := mkUser(t, pool, 1<<40)
	f1 := mkFile(t, pool, seller, nil, "a.pdf", 10)
	f2 := mkFile(t, pool, seller, nil, "b.pdf", 10)
	itemA := mkStoreWithItem(t, d, pool, seller, &f1, nil, 100)
	// Second item in the same store.
	itB, err := d.St.Q.CreateStoreItem(ctx, db.CreateStoreItemParams{
		StoreID: itemA.StoreID, FileID: &f2, Title: "B", PriceCoins: 100,
	})
	if err != nil {
		t.Fatalf("item B: %v", err)
	}
	itemB, _ := d.St.Q.GetStoreItem(ctx, itB.ID)

	creditPack(t, d, buyer, "bytebox_coins_100", "GPA.race-1") // EXACTLY one price

	var wg sync.WaitGroup
	errs := make([]error, 2)
	wg.Add(2)
	go func() { defer wg.Done(); _, errs[0] = d.purchaseItem(ctx, buyer, itemA) }()
	go func() { defer wg.Done(); _, errs[1] = d.purchaseItem(ctx, buyer, itemB) }()
	wg.Wait()

	okCount, brokeCount := 0, 0
	for _, e := range errs {
		switch {
		case e == nil:
			okCount++
		case errors.Is(e, errInsufficientCoins):
			brokeCount++
		default:
			t.Fatalf("unexpected race error: %v", e)
		}
	}
	if okCount != 1 || brokeCount != 1 {
		t.Fatalf("race outcome ok=%d broke=%d, want exactly 1/1", okCount, brokeCount)
	}
	if got := balanceOf(t, d, buyer); got != 0 {
		t.Errorf("buyer balance = %d, want 0", got)
	}
	ledgerInvariant(t, pool, buyer)
	ledgerInvariant(t, pool, seller)
}

func TestCrossPurchaseNoDeadlock(t *testing.T) {
	d, pool := testDeps(t)
	ctx := context.Background()

	a := mkUser(t, pool, 1<<40)
	b := mkUser(t, pool, 1<<40)
	fa := mkFile(t, pool, a, nil, "from-a.pdf", 5)
	fb := mkFile(t, pool, b, nil, "from-b.pdf", 5)
	itemFromA := mkStoreWithItem(t, d, pool, a, &fa, nil, 50)
	itemFromB := mkStoreWithItem(t, d, pool, b, &fb, nil, 50)

	creditPack(t, d, a, "bytebox_coins_100", "GPA.cross-a")
	creditPack(t, d, b, "bytebox_coins_100", "GPA.cross-b")

	var wg sync.WaitGroup
	errs := make([]error, 2)
	wg.Add(2)
	go func() { defer wg.Done(); _, errs[0] = d.purchaseItem(ctx, a, itemFromB) }()
	go func() { defer wg.Done(); _, errs[1] = d.purchaseItem(ctx, b, itemFromA) }()
	wg.Wait()
	// Ascending-UUID lock order means both must complete; a deadlock would
	// surface as a 40P01 error (or the test hanging until Postgres breaks it).
	for i, e := range errs {
		if e != nil {
			t.Fatalf("cross purchase %d failed: %v", i, e)
		}
	}
	// Each spent 50 and earned floor(50*0.7)=35: 100-50+35 = 85.
	for _, u := range []uuid.UUID{a, b} {
		if got := balanceOf(t, d, u); got != 85 {
			t.Errorf("balance of %s = %d, want 85", u, got)
		}
		ledgerInvariant(t, pool, u)
	}
}

func TestCoinPackIdempotency(t *testing.T) {
	d, pool := testDeps(t)
	buyer := mkUser(t, pool, 1<<40)

	// Two DIFFERENT webhook events carrying the SAME store transaction
	// (restore replay): exactly one credit.
	if st := creditPack(t, d, buyer, "bytebox_coins_200", "GPA.dup-1"); st != "coins_credited" {
		t.Fatalf("first credit: %s", st)
	}
	st, err := d.applyCoinEvent(context.Background(), revenuecat.Event{
		ID: "evt-DIFFERENT", Type: "NON_RENEWING_PURCHASE",
		AppUserID: buyer.String(), ProductID: "bytebox_coins_200", TransactionID: "GPA.dup-1",
	}, revenuecat.CoinCredit)
	if err != nil {
		t.Fatalf("replay: %v", err)
	}
	if st != "duplicate_transaction" {
		t.Errorf("replay status = %s, want duplicate_transaction", st)
	}
	if got := balanceOf(t, d, buyer); got != 200 {
		t.Errorf("balance = %d, want 200 (single credit)", got)
	}

	// A refund for the same transaction applies once, and its own replay dedupes.
	for i := 0; i < 2; i++ {
		if _, err := d.applyCoinEvent(context.Background(), revenuecat.Event{
			ID: "evt-refund-" + string(rune('a'+i)), Type: "REFUND",
			AppUserID: buyer.String(), ProductID: "bytebox_coins_200", TransactionID: "GPA.dup-1",
		}, revenuecat.CoinClawback); err != nil {
			t.Fatalf("refund %d: %v", i, err)
		}
	}
	if got := balanceOf(t, d, buyer); got != 0 {
		t.Errorf("balance after refund = %d, want 0", got)
	}
	ledgerInvariant(t, pool, buyer)
}

func TestRefundClawbackBlocksSpendingUntilRepaid(t *testing.T) {
	d, pool := testDeps(t)
	ctx := context.Background()

	seller := mkUser(t, pool, 1<<40)
	buyer := mkUser(t, pool, 1<<40)
	f1 := mkFile(t, pool, seller, nil, "one.pdf", 10)
	f2 := mkFile(t, pool, seller, nil, "two.pdf", 10)
	item1 := mkStoreWithItem(t, d, pool, seller, &f1, nil, 150)
	it2, _ := d.St.Q.CreateStoreItem(ctx, db.CreateStoreItemParams{
		StoreID: item1.StoreID, FileID: &f2, Title: "Two", PriceCoins: 100,
	})
	item2, _ := d.St.Q.GetStoreItem(ctx, it2.ID)

	creditPack(t, d, buyer, "bytebox_coins_200", "GPA.claw-1")
	if _, err := d.purchaseItem(ctx, buyer, item1); err != nil {
		t.Fatalf("purchase: %v", err)
	}
	// Refund the pack AFTER the coins were spent: balance goes negative.
	if _, err := d.applyCoinEvent(ctx, revenuecat.Event{
		ID: "evt-claw", Type: "REFUND", AppUserID: buyer.String(),
		ProductID: "bytebox_coins_200", TransactionID: "GPA.claw-1",
	}, revenuecat.CoinClawback); err != nil {
		t.Fatalf("clawback: %v", err)
	}
	// The refund cascade recovers the seller's 105 (70% of 150) and hands it
	// back to the buyer, so the residual debt is only the 45-coin platform fee
	// the refund wrote off — not the whole 150.
	if got := balanceOf(t, d, buyer); got != -45 {
		t.Errorf("balance = %d, want -45 (150 spent, 105 recovered from the seller)", got)
	}
	if got := balanceOf(t, d, seller); got != 0 {
		t.Errorf("seller balance = %d, want 0 (sale reversed)", got)
	}
	// Spending is blocked while negative.
	if _, err := d.purchaseItem(ctx, buyer, item2); !errors.Is(err, errInsufficientCoins) {
		t.Errorf("negative-balance purchase err = %v, want errInsufficientCoins", err)
	}
	// A fresh pack repays the debt and spending works again.
	creditPack(t, d, buyer, "bytebox_coins_500", "GPA.claw-2")
	if got := balanceOf(t, d, buyer); got != 455 {
		t.Errorf("balance after repay = %d, want 455", got)
	}
	if _, err := d.purchaseItem(ctx, buyer, item2); err != nil {
		t.Errorf("post-repay purchase failed: %v", err)
	}
	ledgerInvariant(t, pool, buyer)
	ledgerInvariant(t, pool, seller)
}

func TestFolderDeliveryMirrorsTree(t *testing.T) {
	d, pool := testDeps(t)
	ctx := context.Background()

	seller := mkUser(t, pool, 1<<40)
	buyer := mkUser(t, pool, 1<<40)

	// root/{r1.pdf} , root/sub/{s1.pdf,s2.pdf} , root/sub/deep/{d1.pdf}
	root := mkFolder(t, pool, seller, nil, "Pack Root")
	sub := mkFolder(t, pool, seller, &root, "Sub")
	deep := mkFolder(t, pool, seller, &sub, "Deep")
	mkFile(t, pool, seller, &root, "r1.pdf", 100)
	mkFile(t, pool, seller, &sub, "s1.pdf", 200)
	mkFile(t, pool, seller, &sub, "s2.pdf", 300)
	mkFile(t, pool, seller, &deep, "d1.pdf", 400)

	item := mkStoreWithItem(t, d, pool, seller, nil, &root, 500)
	creditPack(t, d, buyer, "bytebox_coins_1000", "GPA.tree-1")

	res, err := d.purchaseItem(ctx, buyer, item)
	if err != nil {
		t.Fatalf("purchase: %v", err)
	}
	if len(res.fileIDs) != 4 {
		t.Errorf("delivered %d files, want 4", len(res.fileIDs))
	}
	if res.deliveredFolder == nil {
		t.Fatalf("no delivered folder recorded")
	}
	// The delivered root is named after the ITEM, lives under Purchases, and
	// the subtree mirrors: Sub/Deep with the right files in each.
	var rootName string
	var parentName string
	if err := pool.QueryRow(ctx,
		`SELECT f.name, p.name FROM folders f JOIN folders p ON p.id = f.parent_id
		 WHERE f.id = $1 AND f.owner_id = $2`,
		*res.deliveredFolder, buyer).Scan(&rootName, &parentName); err != nil {
		t.Fatalf("delivered root: %v", err)
	}
	if rootName != "Test Item" || parentName != purchasesRootName {
		t.Errorf("delivered root %q under %q, want \"Test Item\" under %q", rootName, parentName, purchasesRootName)
	}
	var deepFiles int
	if err := pool.QueryRow(ctx,
		`SELECT COUNT(*) FROM files f
		 JOIN folders d ON d.id = f.folder_id AND d.name = 'Deep'
		 JOIN folders s ON s.id = d.parent_id AND s.name = 'Sub'
		 JOIN folders r ON r.id = s.parent_id AND r.id = $1
		 WHERE f.owner_id = $2`,
		*res.deliveredFolder, buyer).Scan(&deepFiles); err != nil {
		t.Fatalf("deep count: %v", err)
	}
	if deepFiles != 1 {
		t.Errorf("files in mirrored Deep = %d, want 1", deepFiles)
	}
	var used int64
	_ = pool.QueryRow(ctx, `SELECT used_bytes FROM users WHERE id = $1`, buyer).Scan(&used)
	if used != 1000 {
		t.Errorf("buyer used_bytes = %d, want 1000", used)
	}
	ledgerInvariant(t, pool, buyer)
}

func TestQuotaFailureRollsEverythingBack(t *testing.T) {
	d, pool := testDeps(t)
	ctx := context.Background()

	seller := mkUser(t, pool, 1<<40)
	buyer := mkUser(t, pool, 100) // 100-byte quota
	fileID := mkFile(t, pool, seller, nil, "big.bin", 5000)
	item := mkStoreWithItem(t, d, pool, seller, &fileID, nil, 100)
	creditPack(t, d, buyer, "bytebox_coins_200", "GPA.quota-1")

	if _, err := d.purchaseItem(ctx, buyer, item); !errors.Is(err, errQuotaExceeded) {
		t.Fatalf("err = %v, want errQuotaExceeded", err)
	}
	if got := balanceOf(t, d, buyer); got != 200 {
		t.Errorf("balance = %d, want 200 (untouched)", got)
	}
	var orders, clones int
	_ = pool.QueryRow(ctx, `SELECT COUNT(*) FROM market_orders WHERE buyer_id = $1`, buyer).Scan(&orders)
	_ = pool.QueryRow(ctx, `SELECT COUNT(*) FROM files WHERE owner_id = $1`, buyer).Scan(&clones)
	if orders != 0 || clones != 0 {
		t.Errorf("rollback leaked: orders=%d clones=%d", orders, clones)
	}
	ledgerInvariant(t, pool, buyer)
	ledgerInvariant(t, pool, seller)
}

func TestEmptyFolderItemChargesNothing(t *testing.T) {
	d, pool := testDeps(t)
	ctx := context.Background()

	seller := mkUser(t, pool, 1<<40)
	buyer := mkUser(t, pool, 1<<40)
	empty := mkFolder(t, pool, seller, nil, "Empty")
	item := mkStoreWithItem(t, d, pool, seller, nil, &empty, 100)
	creditPack(t, d, buyer, "bytebox_coins_100", "GPA.empty-1")

	if _, err := d.purchaseItem(ctx, buyer, item); !errors.Is(err, errEmptyItem) {
		t.Fatalf("err = %v, want errEmptyItem", err)
	}
	if got := balanceOf(t, d, buyer); got != 100 {
		t.Errorf("balance = %d, want 100", got)
	}
}

// earnCoins gives a user REAL marketplace earnings (the only withdrawable
// kind) by selling an item to a pack-funded buyer. Returns seller's cut.
func earnCoins(t *testing.T, d *Deps, pool *pgxpool.Pool, seller uuid.UUID, price int64, txSuffix string) int64 {
	t.Helper()
	buyer := mkUser(t, pool, 1<<40)
	f := mkFile(t, pool, seller, nil, "earn-"+txSuffix+".pdf", 7)
	item := mkStoreWithItem(t, d, pool, seller, &f, nil, price)
	// Fund the buyer with enough packs.
	need := price
	for i := 0; need > 0; i++ {
		creditPack(t, d, buyer, "bytebox_coins_1000", "GPA.earn-"+txSuffix+"-"+string(rune('a'+i)))
		need -= 1000
	}
	if _, err := d.purchaseItem(context.Background(), buyer, item); err != nil {
		t.Fatalf("earn purchase: %v", err)
	}
	return price * 70 / 100
}

func TestWithdrawalHoldRejectRefundAndEarnedCap(t *testing.T) {
	d, pool := testDeps(t)
	ctx := context.Background()

	// Pack-only wallets can NEVER cash out: buying coins with a card and
	// withdrawing them as USDT would eat Play's commission and make refund
	// fraud free money.
	packOnly := mkUser(t, pool, 1<<40)
	creditPack(t, d, packOnly, "bytebox_coins_1000", "GPA.cap-1")
	if _, err := d.createWithdrawal(ctx, packOnly, 1000, "TXaddressaddressaddress", "USDT-TRC20"); !errors.Is(err, errExceedsEarnings) {
		t.Fatalf("pack-only withdrawal err = %v, want errExceedsEarnings", err)
	}

	// A real seller: 2000-coin sale → 1400 earned.
	seller := mkUser(t, pool, 1<<40)
	earned := earnCoins(t, d, pool, seller, 2000, "wd")
	if earned != 1400 {
		t.Fatalf("earned = %d, want 1400", earned)
	}

	// More than earned is refused even with balance to cover it.
	creditPack(t, d, seller, "bytebox_coins_1000", "GPA.wd-topup")
	if _, err := d.createWithdrawal(ctx, seller, 2000, "TXaddressaddressaddress", "USDT-TRC20"); !errors.Is(err, errExceedsEarnings) {
		t.Errorf("over-earnings withdrawal err = %v, want errExceedsEarnings", err)
	}

	wd, err := d.createWithdrawal(ctx, seller, 1000, "TXaddressaddressaddress", "USDT-TRC20")
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if got := balanceOf(t, d, seller); got != 1400 { // 1400+1000-1000 held
		t.Errorf("balance after hold = %d, want 1400", got)
	}
	// Second pending refused.
	if _, err := d.createWithdrawal(ctx, seller, 1000, "TXaddressaddressaddress", "USDT-TRC20"); !errors.Is(err, errWithdrawalPending) && !errors.Is(err, errExceedsEarnings) {
		t.Errorf("second pending err = %v", err)
	}

	// Reject via the REAL admin handler: refund lands.
	r := httptest.NewRequest("POST", "/v1/admin/withdrawals/"+wd.ID.String()+"/reject", nil)
	rctx := chi.NewRouteContext()
	rctx.URLParams.Add("id", wd.ID.String())
	r = r.WithContext(context.WithValue(r.Context(), chi.RouteCtxKey, rctx))
	rec := httptest.NewRecorder()
	d.handleAdminRejectWithdrawal(rec, r)
	if rec.Code != 204 {
		t.Fatalf("reject status = %d body=%s", rec.Code, rec.Body.String())
	}
	if got := balanceOf(t, d, seller); got != 2400 {
		t.Errorf("balance after reject = %d, want 2400", got)
	}
	// A rejected hold frees the earned budget again.
	if _, err := d.createWithdrawal(ctx, seller, 1400, "TXaddressaddressaddress", "USDT-TRC20"); err != nil {
		t.Errorf("post-reject withdrawal refused: %v", err)
	}
	// Double-decide is refused.
	rec2 := httptest.NewRecorder()
	d.handleAdminRejectWithdrawal(rec2, r)
	if rec2.Code != 409 {
		t.Errorf("second reject status = %d, want 409", rec2.Code)
	}
	ledgerInvariant(t, pool, seller)
	ledgerInvariant(t, pool, packOnly)
}

// A refund is delivered as CANCELLATION and must claw back exactly what the
// recorded purchase credited — including pulling back a pending withdrawal
// when the balance would otherwise go negative (the double-dip escape).
func TestClawbackAutoReturnsPendingWithdrawal(t *testing.T) {
	d, pool := testDeps(t)
	ctx := context.Background()

	user := mkUser(t, pool, 1<<40)
	earnCoins(t, d, pool, user, 2000, "claw") // +1400 earned
	creditPack(t, d, user, "bytebox_coins_1000", "GPA.claw-pack")

	// Spend 500 buying someone else's item, then hold 1400 in a withdrawal.
	other := mkUser(t, pool, 1<<40)
	of := mkFile(t, pool, other, nil, "other.pdf", 5)
	oitem := mkStoreWithItem(t, d, pool, other, &of, nil, 500)
	if _, err := d.purchaseItem(ctx, user, oitem); err != nil {
		t.Fatalf("spend: %v", err)
	}
	if _, err := d.createWithdrawal(ctx, user, 1400, "TXaddressaddressaddress", "USDT-TRC20"); err != nil {
		t.Fatalf("withdraw: %v", err)
	}
	if got := balanceOf(t, d, user); got != 500 { // 1400+1000-500-1400
		t.Fatalf("pre-clawback balance = %d, want 500", got)
	}

	// The pack refund arrives AS CANCELLATION (the real RevenueCat shape).
	ev := revenuecat.Event{
		ID: "evt-claw-cancel", Type: "CANCELLATION",
		AppUserID: user.String(), ProductID: "bytebox_coins_1000",
		TransactionID: "GPA.claw-pack",
	}
	if act := revenuecat.ClassifyCoin(ev); act != revenuecat.CoinClawback {
		t.Fatalf("CANCELLATION on a coin product classified %v, want CoinClawback", act)
	}
	st, err := d.applyCoinEvent(ctx, ev, revenuecat.CoinClawback)
	if err != nil || st != "coins_clawed_back" {
		t.Fatalf("clawback: %v %s", err, st)
	}
	// -1000 leaves -500; the cascade recovers the 350 this user paid the other
	// seller (-150), then the pending 1400 withdrawal is auto-returned → 1250.
	if got := balanceOf(t, d, user); got != 1250 {
		t.Errorf("post-clawback balance = %d, want 1250", got)
	}
	if got := balanceOf(t, d, other); got != 0 {
		t.Errorf("other seller balance = %d, want 0 (sale reversed by the cascade)", got)
	}
	var status string
	_ = pool.QueryRow(ctx, `SELECT status FROM withdrawals WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`, user).Scan(&status)
	if status != "rejected" {
		t.Errorf("withdrawal status = %q, want rejected (auto-returned)", status)
	}
	ledgerInvariant(t, pool, user)
}

// Ordering: a refund with no recorded purchase moves nothing, and the
// purchase arriving later is refused credit.
func TestRefundBeforePurchaseNetsZero(t *testing.T) {
	d, pool := testDeps(t)
	ctx := context.Background()
	user := mkUser(t, pool, 1<<40)

	st, err := d.applyCoinEvent(ctx, revenuecat.Event{
		ID: "evt-rbp-1", Type: "CANCELLATION", AppUserID: user.String(),
		ProductID: "bytebox_coins_500", TransactionID: "GPA.rbp",
	}, revenuecat.CoinClawback)
	if err != nil || st != "refund_without_purchase" {
		t.Fatalf("refund-first: %v %s", err, st)
	}
	if got := balanceOf(t, d, user); got != 0 {
		t.Fatalf("balance after orphan refund = %d, want 0", got)
	}
	st, err = d.applyCoinEvent(ctx, revenuecat.Event{
		ID: "evt-rbp-2", Type: "NON_RENEWING_PURCHASE", AppUserID: user.String(),
		ProductID: "bytebox_coins_500", TransactionID: "GPA.rbp",
	}, revenuecat.CoinCredit)
	if err != nil || st != "purchase_after_refund" {
		t.Fatalf("purchase-after-refund: %v %s", err, st)
	}
	if got := balanceOf(t, d, user); got != 0 {
		t.Errorf("balance after late purchase = %d, want 0 (already refunded)", got)
	}
	ledgerInvariant(t, pool, user)
}

// REFUND_REVERSED re-credits exactly once.
func TestRefundReversedRecredits(t *testing.T) {
	d, pool := testDeps(t)
	ctx := context.Background()
	user := mkUser(t, pool, 1<<40)

	creditPack(t, d, user, "bytebox_coins_500", "GPA.rr")
	if _, err := d.applyCoinEvent(ctx, revenuecat.Event{
		ID: "evt-rr-1", Type: "CANCELLATION", AppUserID: user.String(),
		ProductID: "bytebox_coins_500", TransactionID: "GPA.rr",
	}, revenuecat.CoinClawback); err != nil {
		t.Fatalf("refund: %v", err)
	}
	if got := balanceOf(t, d, user); got != 0 {
		t.Fatalf("balance after refund = %d, want 0", got)
	}
	for i := 0; i < 2; i++ { // second application dedupes
		if _, err := d.applyCoinEvent(ctx, revenuecat.Event{
			ID: "evt-rr-2", Type: "REFUND_REVERSED", AppUserID: user.String(),
			ProductID: "bytebox_coins_500", TransactionID: "GPA.rr",
		}, revenuecat.CoinRefundReversed); err != nil {
			t.Fatalf("reversal %d: %v", i, err)
		}
	}
	if got := balanceOf(t, d, user); got != 500 {
		t.Errorf("balance after reversal = %d, want 500 (single re-credit)", got)
	}
	ledgerInvariant(t, pool, user)
}

// Belt-and-braces: admin cannot mark a withdrawal paid over a negative wallet.
func TestAdminPaidRefusedOnNegativeWallet(t *testing.T) {
	d, pool := testDeps(t)
	ctx := context.Background()
	user := mkUser(t, pool, 1<<40)
	earnCoins(t, d, pool, user, 2000, "neg")
	wd, err := d.createWithdrawal(ctx, user, 1000, "TXaddressaddressaddress", "USDT-TRC20")
	if err != nil {
		t.Fatalf("withdraw: %v", err)
	}
	// Force the state a clawback would leave if auto-return were bypassed.
	if _, err := pool.Exec(ctx, `UPDATE wallets SET balance = -100 WHERE user_id = $1`, user); err != nil {
		t.Fatalf("force negative: %v", err)
	}
	r := httptest.NewRequest("POST", "/v1/admin/withdrawals/"+wd.ID.String()+"/paid", nil)
	rctx := chi.NewRouteContext()
	rctx.URLParams.Add("id", wd.ID.String())
	r = r.WithContext(context.WithValue(r.Context(), chi.RouteCtxKey, rctx))
	rec := httptest.NewRecorder()
	d.handleAdminMarkWithdrawalPaid(rec, r)
	if rec.Code != 409 || !strings.Contains(rec.Body.String(), "wallet_negative") {
		t.Errorf("paid over negative wallet: status %d body %s, want 409 wallet_negative", rec.Code, rec.Body.String())
	}
}

// valkeyAddrForTests points at the same Valkey/Redis the dev stack uses.
// Overridable so CI can point elsewhere.
func valkeyAddrForTests() string {
	if v := os.Getenv("BB_TEST_VALKEY_ADDR"); v != "" {
		return v
	}
	return "localhost:6379"
}
