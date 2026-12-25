-- +goose Up
-- Store billing via RevenueCat (Google Play today, App Store later).
--
-- Design: the RevenueCat webhook is the SOLE grant authority. `users.plan`
-- stays the gate every other handler already reads, so nothing downstream
-- changes. `subscriptions` becomes the ledger the sweeper and the revoke guard
-- read, so a lapsed subscriber can be caught even if a webhook is never
-- delivered.

-- Idempotency ledger for provider webhooks.
--
-- Claim-style, deliberately NOT insert-only dedupe: with insert-only, a
-- delivery that fails AFTER the row lands (entitlement write errors, handler
-- 500s) is acked as "duplicate" on RevenueCat's retry, the retry stops, and the
-- buyer is charged with nothing granted. Re-claiming an unprocessed row keeps
-- the retry meaningful.
CREATE TABLE IF NOT EXISTS webhook_events (
    id           bigserial PRIMARY KEY,
    provider     text        NOT NULL,
    external_id  text        NOT NULL,
    payload      jsonb       NOT NULL DEFAULT '{}'::jsonb,
    received_at  timestamptz NOT NULL DEFAULT now(),
    processed_at timestamptz,
    UNIQUE (provider, external_id)
);

-- subscriptions gains the RevenueCat rail.
ALTER TABLE subscriptions DROP CONSTRAINT IF EXISTS subscriptions_provider_check;
ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_provider_check
    CHECK (provider IN ('razorpay', 'apple', 'google', 'revenuecat'));

ALTER TABLE subscriptions
    ADD COLUMN IF NOT EXISTS store       text,        -- play_store | app_store | promo
    ADD COLUMN IF NOT EXISTS product_id  text,        -- RAW store id, may carry a ':basePlan' suffix
    ADD COLUMN IF NOT EXISTS rc_event_at timestamptz; -- source event time; discards out-of-order webhooks

-- The index created in 0001 is PARTIAL (WHERE external_id IS NOT NULL).
-- Postgres refuses to infer a partial index for ON CONFLICT unless the
-- statement repeats the predicate verbatim, so `ON CONFLICT (provider,
-- external_id)` raises SQLSTATE 42P10 against it -- and sqlc cannot catch that
-- (no `database:` block, so codegen is static-parse only), meaning it would
-- first fail on a real purchase. Replace it with a plain unique index that
-- ON CONFLICT can target unambiguously. NULLs remain distinct in a Postgres
-- unique index, so rows without an external_id are unaffected.
DROP INDEX IF EXISTS idx_subscriptions_provider_ext;
CREATE UNIQUE INDEX IF NOT EXISTS idx_subscriptions_provider_ext
    ON subscriptions (provider, external_id);

-- Expiry sweeper lookup.
CREATE INDEX IF NOT EXISTS idx_subscriptions_expiry
    ON subscriptions (status, current_period_end);

-- Server-side paywall kill-switch, alongside the existing ads flags, so the
-- paywall can be pulled without shipping a store release.
ALTER TABLE ads_config
    ADD COLUMN IF NOT EXISTS billing_enabled boolean NOT NULL DEFAULT false;

-- +goose Down
ALTER TABLE ads_config DROP COLUMN IF EXISTS billing_enabled;

DROP INDEX IF EXISTS idx_subscriptions_expiry;
DROP INDEX IF EXISTS idx_subscriptions_provider_ext;
CREATE UNIQUE INDEX IF NOT EXISTS idx_subscriptions_provider_ext
    ON subscriptions (provider, external_id) WHERE external_id IS NOT NULL;

ALTER TABLE subscriptions
    DROP COLUMN IF EXISTS rc_event_at,
    DROP COLUMN IF EXISTS product_id,
    DROP COLUMN IF EXISTS store;

ALTER TABLE subscriptions DROP CONSTRAINT IF EXISTS subscriptions_provider_check;
ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_provider_check
    CHECK (provider IN ('razorpay', 'apple', 'google'));

DROP TABLE IF EXISTS webhook_events;
