-- +goose Up
-- Watch & Earn + Refer & Earn, on a TWO-BUCKET wallet.
--
-- bucket 'real'  = paid coins (packs) and sale earnings — withdrawable under
--                  the 0048 earned-cap.
-- bucket 'bonus' = promotional coins (ad rewards, referral bonuses) —
--                  spendable EVERYWHERE, withdrawable NEVER.
--
-- Purchases spend bonus first; the seller's 70% arrives split pro-rata by how
-- the buyer paid, and only the real share touches total_earned. Promotional
-- coins therefore circulate forever but can never exit as crypto — which is
-- what keeps "watch an ad" from becoming "mint USDT".
ALTER TABLE wallets ADD COLUMN IF NOT EXISTS bonus_balance BIGINT NOT NULL DEFAULT 0;

ALTER TABLE coin_ledger ADD COLUMN IF NOT EXISTS bucket TEXT NOT NULL DEFAULT 'real'
    CHECK (bucket IN ('real','bonus'));
ALTER TABLE coin_ledger DROP CONSTRAINT coin_ledger_kind_check;
ALTER TABLE coin_ledger ADD CONSTRAINT coin_ledger_kind_check CHECK (kind IN (
    'pack_purchase','pack_refund','item_purchase','item_sale',
    'withdrawal_hold','withdrawal_rejected','admin_adjust',
    'ad_reward','referral_bonus','referral_commission'));

ALTER TABLE market_orders ADD COLUMN IF NOT EXISTS bonus_coins_used BIGINT NOT NULL DEFAULT 0;

-- One row per VERIFIED rewarded-ad view (AdMob SSV callback). transaction_id
-- is the idempotency key: Google retries callbacks, and a replayed insert is
-- a no-op. day powers the daily-cap count and the streak computation.
CREATE TABLE IF NOT EXISTS ad_rewards (
    id             BIGSERIAL PRIMARY KEY,
    user_id        UUID   NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    transaction_id TEXT   NOT NULL UNIQUE,
    coins          BIGINT NOT NULL,
    day            DATE   NOT NULL,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ad_rewards_user_day ON ad_rewards(user_id, day DESC);

-- Referral coin grants ride the existing referrals table (0004): the invitee
-- signup bonus stamps once, the inviter bonus stamps on the invitee's FIRST
-- purchase (pack or item) — signup alone must not pay the inviter, or fake
-- account farms print coins.
ALTER TABLE referrals
    ADD COLUMN IF NOT EXISTS invitee_coins_granted_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS inviter_coins_granted_at TIMESTAMPTZ;

-- All knobs server-side, flippable without a release. earn_enabled gates the
-- whole surface (dark by default).
ALTER TABLE ads_config
    ADD COLUMN IF NOT EXISTS earn_enabled boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS earn_reward_per_ad integer NOT NULL DEFAULT 2,
    ADD COLUMN IF NOT EXISTS earn_daily_cap integer NOT NULL DEFAULT 20,
    ADD COLUMN IF NOT EXISTS earn_milestone_every integer NOT NULL DEFAULT 5,
    ADD COLUMN IF NOT EXISTS earn_milestone_bonus integer NOT NULL DEFAULT 5,
    ADD COLUMN IF NOT EXISTS earn_streak_max_bonus integer NOT NULL DEFAULT 7,
    ADD COLUMN IF NOT EXISTS referral_coins_invitee integer NOT NULL DEFAULT 50,
    ADD COLUMN IF NOT EXISTS referral_coins_inviter integer NOT NULL DEFAULT 100,
    ADD COLUMN IF NOT EXISTS referral_fee_commission_pct integer NOT NULL DEFAULT 10,
    ADD COLUMN IF NOT EXISTS referral_pack_commission_pct integer NOT NULL DEFAULT 5;

-- +goose Down
ALTER TABLE ads_config
    DROP COLUMN IF EXISTS earn_enabled,
    DROP COLUMN IF EXISTS earn_reward_per_ad,
    DROP COLUMN IF EXISTS earn_daily_cap,
    DROP COLUMN IF EXISTS earn_milestone_every,
    DROP COLUMN IF EXISTS earn_milestone_bonus,
    DROP COLUMN IF EXISTS earn_streak_max_bonus,
    DROP COLUMN IF EXISTS referral_coins_invitee,
    DROP COLUMN IF EXISTS referral_coins_inviter,
    DROP COLUMN IF EXISTS referral_fee_commission_pct,
    DROP COLUMN IF EXISTS referral_pack_commission_pct;
ALTER TABLE referrals
    DROP COLUMN IF EXISTS invitee_coins_granted_at,
    DROP COLUMN IF EXISTS inviter_coins_granted_at;
DROP TABLE IF EXISTS ad_rewards;
ALTER TABLE market_orders DROP COLUMN IF EXISTS bonus_coins_used;
DELETE FROM coin_ledger WHERE kind IN ('ad_reward','referral_bonus','referral_commission');
ALTER TABLE coin_ledger DROP CONSTRAINT coin_ledger_kind_check;
ALTER TABLE coin_ledger ADD CONSTRAINT coin_ledger_kind_check CHECK (kind IN (
    'pack_purchase','pack_refund','item_purchase','item_sale',
    'withdrawal_hold','withdrawal_rejected','admin_adjust'));
ALTER TABLE coin_ledger DROP COLUMN IF EXISTS bucket;
ALTER TABLE wallets DROP COLUMN IF EXISTS bonus_balance;
