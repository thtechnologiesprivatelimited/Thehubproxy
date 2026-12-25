-- name: EnsureWallet :exec
INSERT INTO wallets (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING;

-- name: LockWallet :one
-- Row lock for every balance mutation; hold it for the WHOLE spending tx so a
-- concurrent purchase/withdrawal serializes behind the balance check.
SELECT * FROM wallets WHERE user_id = $1 FOR UPDATE;

-- name: GetWallet :one
SELECT * FROM wallets WHERE user_id = $1 LIMIT 1;

-- name: CreditWallet :one
UPDATE wallets
SET balance = balance + $2, total_earned = total_earned + $2, updated_at = now()
WHERE user_id = $1
RETURNING *;

-- name: DebitWallet :one
UPDATE wallets
SET balance = balance - $2, total_spent = total_spent + $2, updated_at = now()
WHERE user_id = $1
RETURNING *;

-- name: AdjustWalletBalance :one
-- Signed adjustment with NO lifetime-counter side effects: refund clawbacks
-- and withdrawal holds/refunds are not earning or spending.
UPDATE wallets
SET balance = balance + $2, updated_at = now()
WHERE user_id = $1
RETURNING *;

-- name: AdjustWalletBonus :one
-- Signed adjustment of the PROMOTIONAL bucket (ad rewards, referral bonuses).
-- Never touches total_earned: bonus coins are not withdrawable earnings.
UPDATE wallets
SET bonus_balance = bonus_balance + $2, updated_at = now()
WHERE user_id = $1
RETURNING *;

-- name: DebitWalletSplit :one
-- A purchase debit across both buckets (bonus spent first, computed by the
-- caller under the wallet lock). total_spent counts the full price.
UPDATE wallets
SET balance = balance - sqlc.arg('real_coins'),
    bonus_balance = bonus_balance - sqlc.arg('bonus_coins'),
    total_spent = total_spent + sqlc.arg('real_coins') + sqlc.arg('bonus_coins'),
    updated_at = now()
WHERE user_id = sqlc.arg('user_id')
RETURNING *;

-- name: CreditWalletSplit :one
-- A sale/commission credit across both buckets. ONLY the real share counts as
-- earnings (= withdrawable under the earned-cap); the bonus share stays
-- promotional forever.
UPDATE wallets
SET balance = balance + sqlc.arg('real_coins'),
    bonus_balance = bonus_balance + sqlc.arg('bonus_coins'),
    total_earned = total_earned + sqlc.arg('real_coins'),
    updated_at = now()
WHERE user_id = sqlc.arg('user_id')
RETURNING *;

-- name: ReverseSaleEarnings :one
-- Undo a sale credit: the coins AND the earnings counter must both go, or the
-- money stays withdrawable under the earned-cap.
UPDATE wallets
SET balance = balance - $2, total_earned = total_earned - $2, updated_at = now()
WHERE user_id = $1
RETURNING *;

-- name: InsertCoinLedger :one
INSERT INTO coin_ledger (user_id, delta, kind, bucket, ref_id, external_id, note)
VALUES ($1, $2, $3, $4, $5, $6, $7)
RETURNING *;

-- name: SumLedgerKind :one
SELECT COALESCE(SUM(delta), 0)::bigint FROM coin_ledger WHERE user_id = $1 AND kind = $2;

-- name: ListCoinLedger :many
SELECT * FROM coin_ledger
WHERE user_id = sqlc.arg('user_id')
  AND (sqlc.narg('before')::bigint IS NULL OR id < sqlc.narg('before')::bigint)
ORDER BY id DESC
LIMIT sqlc.arg('page_size');

-- name: CoinPackClaim :execrows
-- Idempotency claim per store transaction+direction; 0 rows = already applied.
INSERT INTO coin_pack_events (transaction_id, kind, user_id, product_id, coins, environment)
VALUES ($1, $2, $3, $4, $5, $6)
ON CONFLICT DO NOTHING;

-- name: GetCoinPackEvent :one
SELECT * FROM coin_pack_events WHERE transaction_id = $1 AND kind = $2 LIMIT 1;

-- name: CreateWithdrawal :one
INSERT INTO withdrawals (user_id, amount_coins, crypto_address, crypto_network)
VALUES ($1, $2, $3, $4)
RETURNING *;

-- name: CountPendingWithdrawals :one
SELECT COUNT(*) FROM withdrawals WHERE user_id = $1 AND status = 'pending';

-- name: WithdrawnTotal :one
-- Lifetime coins already committed to payouts (pending holds + paid). The
-- earned-cap: amount + this must never exceed wallets.total_earned, so
-- Play-purchased coins are spend-only and can never be cashed out as crypto.
SELECT COALESCE(SUM(amount_coins), 0)::bigint FROM withdrawals
WHERE user_id = $1 AND status IN ('pending','paid');

-- name: ListPendingWithdrawalsForUpdate :many
SELECT * FROM withdrawals WHERE user_id = $1 AND status = 'pending'
ORDER BY created_at FOR UPDATE;

-- name: PendingWithdrawalAmount :one
SELECT COALESCE(SUM(amount_coins), 0)::bigint FROM withdrawals
WHERE user_id = $1 AND status = 'pending';

-- name: ListWithdrawalsByUser :many
SELECT * FROM withdrawals WHERE user_id = $1 ORDER BY created_at DESC;

-- name: ListWithdrawalsAdmin :many
-- Carries the wallet balance and lifetime earnings so the payout operator can
-- see a refund-clawed (negative) balance before sending anything.
SELECT w.*, u.display_name, u.email, u.phone,
       COALESCE(wal.balance, 0)::bigint AS wallet_balance,
       COALESCE(wal.total_earned, 0)::bigint AS wallet_total_earned
FROM withdrawals w
JOIN users u ON u.id = w.user_id
LEFT JOIN wallets wal ON wal.user_id = w.user_id
WHERE sqlc.arg('status')::text = '' OR w.status = sqlc.arg('status')::text
ORDER BY w.created_at ASC;

-- name: GetWithdrawalForUpdate :one
SELECT * FROM withdrawals WHERE id = $1 FOR UPDATE;

-- name: SetWithdrawalStatus :exec
UPDATE withdrawals SET status = $2, admin_note = $3, decided_at = now() WHERE id = $1;
