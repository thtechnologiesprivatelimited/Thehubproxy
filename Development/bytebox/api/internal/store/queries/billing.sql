-- name: WebhookClaim :execrows
-- Claim a delivery for processing. Returns 1 when this call owns the work.
-- Re-admits a previously-failed delivery (processed_at still NULL) so a retry
-- is meaningful; a delivery already marked processed returns 0 = true duplicate.
INSERT INTO webhook_events (provider, external_id, payload)
VALUES (@provider, @external_id, @payload)
ON CONFLICT (provider, external_id) DO UPDATE
    SET received_at = now()
    WHERE webhook_events.processed_at IS NULL;

-- name: WebhookMarkProcessed :exec
UPDATE webhook_events SET processed_at = now()
WHERE provider = @provider AND external_id = @external_id;

-- name: SubscriptionUpsertFromRC :exec
-- The webhook grant/revoke path. Guards, in order:
--   1. rc_event_at strict '<' -- discards out-of-order deliveries. Strict, not
--      '<=': RevenueCat can emit two events sharing a millisecond, and '<='
--      would let delivery order decide which wins.
--   2. provider = 'revenuecat' is implied by the conflict target, so a Razorpay
--      row for the same user is never touched.
INSERT INTO subscriptions (
    user_id, plan_id, provider, external_id, status,
    current_period_end, store, product_id, rc_event_at
) VALUES (
    @user_id, @plan_id, 'revenuecat', @external_id, @status,
    sqlc.narg(current_period_end), sqlc.narg(store), sqlc.narg(product_id), @rc_event_at
)
ON CONFLICT (provider, external_id) DO UPDATE
    SET status             = EXCLUDED.status,
        plan_id            = EXCLUDED.plan_id,
        current_period_end = EXCLUDED.current_period_end,
        store              = COALESCE(EXCLUDED.store, subscriptions.store),
        product_id         = COALESCE(EXCLUDED.product_id, subscriptions.product_id),
        rc_event_at        = EXCLUDED.rc_event_at,
        updated_at         = now()
    WHERE subscriptions.rc_event_at IS NULL
       OR subscriptions.rc_event_at < EXCLUDED.rc_event_at;

-- name: SubscriptionActiveCountForUser :one
-- Does this user still hold ANY live subscription? Drives the revoke decision
-- so cancelling one product while another is live never drops the plan.
-- current_period_end IS NULL is deliberately NOT counted as active: a row whose
-- expiry never resolved would otherwise pin the user to premium forever.
SELECT count(*)::bigint FROM subscriptions
WHERE user_id = @user_id
  AND status = 'active'
  AND current_period_end IS NOT NULL
  AND current_period_end > now();

-- name: SubscriptionsExpiredUserIDs :many
-- Sweeper: users still marked premium whose newest subscription lapsed. The
-- backstop for a missed EXPIRATION webhook (RevenueCat outage, Cloudflare 403,
-- token drift) -- without it a lapsed subscriber keeps premium indefinitely,
-- because users.plan carries no expiry of its own.
SELECT u.id FROM users u
WHERE u.plan <> 'free'
  AND EXISTS (SELECT 1 FROM subscriptions s WHERE s.user_id = u.id)
  AND NOT EXISTS (
      SELECT 1 FROM subscriptions s
      WHERE s.user_id = u.id
        AND s.status = 'active'
        AND s.current_period_end IS NOT NULL
        AND s.current_period_end > now()
  )
LIMIT @lim;

-- name: SubscriptionExpireStale :exec
-- Flip lapsed rows to 'expired' so the ledger agrees with reality.
UPDATE subscriptions SET status = 'expired', updated_at = now()
WHERE status = 'active'
  AND current_period_end IS NOT NULL
  AND current_period_end <= now();

-- name: SubscriptionLatestForUser :one
SELECT * FROM subscriptions
WHERE user_id = @user_id
ORDER BY COALESCE(current_period_end, created_at) DESC
LIMIT 1;
