-- name: InsertAdReward :execrows
-- ON CONFLICT DO NOTHING on the UNIQUE transaction_id: Google retries SSV
-- callbacks, and a replay must never credit twice. Full unique index — legal.
INSERT INTO ad_rewards (user_id, transaction_id, coins, day)
VALUES ($1, $2, $3, $4)
ON CONFLICT DO NOTHING;

-- name: CountAdRewardsOnDay :one
SELECT COUNT(*) FROM ad_rewards WHERE user_id = $1 AND day = $2;

-- name: SumAdRewardCoinsOnDay :one
SELECT COALESCE(SUM(coins), 0)::bigint FROM ad_rewards WHERE user_id = $1 AND day = $2;

-- name: ListAdRewardDays :many
-- Distinct recent activity days, newest first — the streak walk.
SELECT DISTINCT day FROM ad_rewards
WHERE user_id = $1 AND day >= $2
ORDER BY day DESC;

-- name: GetReferralByInvitee :one
SELECT * FROM referrals WHERE invitee_id = $1 LIMIT 1;

-- name: ListBuyerOrdersForReversal :many
-- The buyer's purchases that still have recoverable seller credit, newest
-- first: a refund unwinds the most recent spending before older history.
-- Locked FOR UPDATE so two concurrent refunds can't both claim the same sale.
SELECT * FROM market_orders
WHERE buyer_id = $1 AND seller_reversed_coins < seller_coins
ORDER BY created_at DESC
FOR UPDATE;

-- name: AddOrderReversedCoins :exec
UPDATE market_orders SET seller_reversed_coins = seller_reversed_coins + $2 WHERE id = $1;

-- name: GetCommissionLedgerForTx :many
-- Referral commission already paid for a store transaction, so a refund of
-- that transaction can take it back from whoever received it.
SELECT * FROM coin_ledger
WHERE external_id = $1 AND kind = 'referral_commission' AND delta > 0;

-- name: StampInviteeCoins :execrows
-- One signup bonus per invitee, ever. execrows=0 means already granted.
UPDATE referrals SET invitee_coins_granted_at = now()
WHERE invitee_id = $1 AND invitee_coins_granted_at IS NULL;

-- name: StampInviterCoins :execrows
-- The inviter's bonus fires on the invitee's FIRST purchase (pack or item),
-- once, ever — signup alone must not pay the inviter or fake-account farms
-- print coins. execrows=0 means already granted (or no referral).
UPDATE referrals SET inviter_coins_granted_at = now()
WHERE invitee_id = $1 AND inviter_coins_granted_at IS NULL;
