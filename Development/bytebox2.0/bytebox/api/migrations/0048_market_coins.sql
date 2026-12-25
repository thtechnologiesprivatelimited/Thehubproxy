-- +goose Up
-- Marketplace + ByteCoin wallet.
--
-- Design: coins are an integer virtual currency (1 INR = 2 coins). Packs are
-- bought through the RevenueCat webhook (the SOLE credit authority, like the
-- 0046 subscription rail); every balance mutation writes a coin_ledger row in
-- the same transaction, so SUM(coin_ledger.delta) == wallets.balance is an
-- auditable invariant. Stores are link-only: the token is the whole gate,
-- exactly like shares.token.

-- Wallet is a separate table, NOT a users column: the purchase transaction
-- holds the row FOR UPDATE through delivery (potentially many file clones),
-- and locking users that long would stall concurrent uploads (AddUsedBytes).
-- balance has deliberately NO >= 0 CHECK: a refunded coin pack claws back
-- coins that may already be spent, driving the balance negative; spending
-- paths require balance >= amount under the lock, so a negative balance
-- blocks spending until new purchases restore it.
CREATE TABLE IF NOT EXISTS wallets (
    user_id      UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    balance      BIGINT      NOT NULL DEFAULT 0,
    total_earned BIGINT      NOT NULL DEFAULT 0,
    total_spent  BIGINT      NOT NULL DEFAULT 0,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS coin_ledger (
    id          BIGSERIAL PRIMARY KEY,
    user_id     UUID   NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    delta       BIGINT NOT NULL,
    kind        TEXT   NOT NULL CHECK (kind IN (
                    'pack_purchase','pack_refund',
                    'item_purchase','item_sale',
                    'withdrawal_hold','withdrawal_rejected',
                    'admin_adjust')),
    ref_id      UUID,
    external_id TEXT,
    note        TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_coin_ledger_user_created
    ON coin_ledger(user_id, created_at DESC);

-- Pack idempotency, keyed on the store TRANSACTION id. webhook_events dedupes
-- deliveries of one event; it cannot dedupe two DIFFERENT events (e.g. a
-- restore replay) for the same store transaction. A user+product upsert is
-- wrong the other way: repeat purchases of the same pack are legitimate and
-- must each credit. Composite PRIMARY KEY (full index) keeps
-- ON CONFLICT DO NOTHING legal - no 42P10 partial-index trap.
--
-- This table is also the refund ORACLE: a clawback debits the recorded user
-- and coins from the 'purchase' row, never trusting the refund event's own
-- fields. environment records SANDBOX credits (license testers) for audit.
CREATE TABLE IF NOT EXISTS coin_pack_events (
    transaction_id TEXT   NOT NULL,
    kind           TEXT   NOT NULL CHECK (kind IN ('purchase','refund','refund_reversed')),
    user_id        UUID   NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    product_id     TEXT   NOT NULL,
    coins          BIGINT NOT NULL,
    environment    TEXT   NOT NULL DEFAULT '',
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (transaction_id, kind)
);

-- One store per user; the token is the only way in (no public directory).
CREATE TABLE IF NOT EXISTS stores (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id    UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    token       TEXT NOT NULL UNIQUE,
    name        TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    avatar_blob TEXT REFERENCES blobs(sha256),
    cover_blob  TEXT REFERENCES blobs(sha256),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    deleted_at  TIMESTAMPTZ
);

-- file_id/folder_id are SET NULL, not CASCADE: source files are routinely
-- HARD-deleted (trash purge, 30-day janitor), and a cascade here would take
-- the item AND its market_orders (sales history, fee records) down with it.
-- Both-NULL means "content gone": hidden from the public listing, refused at
-- purchase. Exactly-one-at-listing is enforced by the create handler.
CREATE TABLE IF NOT EXISTS store_items (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id    UUID NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    file_id     UUID REFERENCES files(id) ON DELETE SET NULL,
    folder_id   UUID REFERENCES folders(id) ON DELETE SET NULL,
    title       TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    price_coins BIGINT  NOT NULL CHECK (price_coins >= 1),
    active      BOOLEAN NOT NULL DEFAULT TRUE,
    sales_count INTEGER NOT NULL DEFAULT 0,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    deleted_at  TIMESTAMPTZ,
    CHECK (NOT (file_id IS NOT NULL AND folder_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_store_items_store
    ON store_items(store_id, created_at DESC);

-- Stores a user has opened via link; powers the Marketplace tab list.
CREATE TABLE IF NOT EXISTS store_access (
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store_id    UUID NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    unlocked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, store_id)
);

-- seller_coins = price*70/100 (floor), fee_coins = price - seller_coins.
-- The fee is platform revenue: recorded here, credited to no wallet.
-- item_title is a snapshot - items are editable and delistable afterwards.
-- Every FK cascades: account deletion (a store requirement) must never be
-- blocked by sales history. The buyer's delivered files are their own rows and
-- survive; the order record dies with whichever side is deleted.
CREATE TABLE IF NOT EXISTS market_orders (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    item_id      UUID NOT NULL REFERENCES store_items(id) ON DELETE CASCADE,
    store_id     UUID NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    buyer_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    seller_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    price_coins  BIGINT NOT NULL,
    seller_coins BIGINT NOT NULL,
    fee_coins    BIGINT NOT NULL,
    item_title   TEXT   NOT NULL,
    -- For folder items: the buyer's Purchases/<title> mirror, so "open my
    -- purchase" lands somewhere. NULL for single-file items.
    delivered_folder_id UUID REFERENCES folders(id) ON DELETE SET NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_market_orders_buyer ON market_orders(buyer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_market_orders_store ON market_orders(store_id, created_at DESC);
-- One purchase of an item per buyer (v1). FULL unique index; the handler
-- translates 23505 into 409 already_purchased.
CREATE UNIQUE INDEX IF NOT EXISTS idx_market_orders_buyer_item
    ON market_orders(buyer_id, item_id);

-- The buyer's delivered clones. src_file_id is provenance only, deliberately
-- no FK - the seller may purge the source later.
CREATE TABLE IF NOT EXISTS market_order_files (
    id          BIGSERIAL PRIMARY KEY,
    order_id    UUID NOT NULL REFERENCES market_orders(id) ON DELETE CASCADE,
    file_id     UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    src_file_id UUID,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_market_order_files_order ON market_order_files(order_id);

-- Crypto cash-out, admin-processed off-platform. Hold-at-request: creating a
-- request debits the wallet immediately (ledger withdrawal_hold), so pending
-- payouts cannot be double-spent; reject refunds, paid only flips status.
-- One pending request per user is enforced by check-then-insert under the
-- wallet lock (NOT a partial unique index - the 42P10 rule).
CREATE TABLE IF NOT EXISTS withdrawals (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    amount_coins   BIGINT NOT NULL CHECK (amount_coins >= 1000),
    crypto_address TEXT NOT NULL,
    crypto_network TEXT NOT NULL,
    status         TEXT NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending','paid','rejected')),
    admin_note     TEXT,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    decided_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_withdrawals_status ON withdrawals(status, created_at);
CREATE INDEX IF NOT EXISTS idx_withdrawals_user ON withdrawals(user_id, created_at DESC);

-- Kill switches on the existing public /v1/config rail (handleConfig reads
-- ads_config with a raw QueryRow, so ALTER is regen-safe).
ALTER TABLE ads_config
    ADD COLUMN IF NOT EXISTS market_enabled boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS coins_enabled  boolean NOT NULL DEFAULT false;

-- notify() with a kind outside this CHECK fails (and logs) silently.
ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check
    CHECK (kind IN ('info','upload','share','storage','referral','system','contact_request','market'));

-- +goose Down
-- Rows written with the new kind must go before the old CHECK can come back.
DELETE FROM notifications WHERE kind = 'market';
ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check
    CHECK (kind IN ('info','upload','share','storage','referral','system','contact_request'));
ALTER TABLE ads_config
    DROP COLUMN IF EXISTS market_enabled,
    DROP COLUMN IF EXISTS coins_enabled;
DROP TABLE IF EXISTS withdrawals;
DROP TABLE IF EXISTS market_order_files;
DROP TABLE IF EXISTS market_orders;
DROP TABLE IF EXISTS store_access;
DROP TABLE IF EXISTS store_items;
DROP TABLE IF EXISTS stores;
DROP TABLE IF EXISTS coin_pack_events;
DROP TABLE IF EXISTS coin_ledger;
DROP TABLE IF EXISTS wallets;
