-- +goose Up
-- Refund recovery: a refunded coin pack must unwind everything it funded.
--
-- Before this, a clawback only debited the refunded BUYER. Two colluding
-- accounts could therefore mint real money: B buys packs, buys A's store item
-- (A's 70% lands in total_earned = withdrawable), B refunds the packs through
-- Play (money returned in full), A withdraws USDT. The buyer's negative
-- balance was a dead letter nobody could collect.
--
-- Now a clawback walks the buyer's purchases newest-first and reverses the
-- seller's REAL credit until the debt is covered. seller_reversed_coins
-- records how much of an order has already been unwound so a second refund
-- can never double-recover from the same sale.
ALTER TABLE market_orders
    ADD COLUMN IF NOT EXISTS seller_reversed_coins BIGINT NOT NULL DEFAULT 0;

ALTER TABLE coin_ledger DROP CONSTRAINT coin_ledger_kind_check;
ALTER TABLE coin_ledger ADD CONSTRAINT coin_ledger_kind_check CHECK (kind IN (
    'pack_purchase','pack_refund','item_purchase','item_sale',
    'withdrawal_hold','withdrawal_rejected','admin_adjust',
    'ad_reward','referral_bonus','referral_commission',
    -- reversals written by the refund cascade
    'sale_reversed','purchase_reversed','commission_reversed'));

-- +goose Down
DELETE FROM coin_ledger WHERE kind IN ('sale_reversed','purchase_reversed','commission_reversed');
ALTER TABLE coin_ledger DROP CONSTRAINT coin_ledger_kind_check;
ALTER TABLE coin_ledger ADD CONSTRAINT coin_ledger_kind_check CHECK (kind IN (
    'pack_purchase','pack_refund','item_purchase','item_sale',
    'withdrawal_hold','withdrawal_rejected','admin_adjust',
    'ad_reward','referral_bonus','referral_commission'));
ALTER TABLE market_orders DROP COLUMN IF EXISTS seller_reversed_coins;
