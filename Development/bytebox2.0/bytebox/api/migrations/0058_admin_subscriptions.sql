-- +goose Up
-- Admin-granted premium becomes a first-class ledger entry (provider='admin').
--
-- Before this, handleAdminSetUserPlan wrote users.plan only. The hourly
-- sweeper derives plan from the subscriptions ledger, so any admin-comped user
-- who ALSO ever had a store subscription was silently downgraded within the
-- hour: their old store rows exist (satisfying the sweeper's EXISTS check) but
-- none are active, and the comp itself had no row to keep them premium. With a
-- provider='admin' row, recomputePlan and the sweeper honour comps like any
-- other live subscription, and revoking the comp is an ordinary row expiry.
ALTER TABLE subscriptions DROP CONSTRAINT IF EXISTS subscriptions_provider_check;
ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_provider_check
    CHECK (provider IN ('razorpay', 'apple', 'google', 'revenuecat', 'admin'));

-- +goose Down
-- Remove admin rows first or the tightened CHECK cannot be restored.
DELETE FROM subscriptions WHERE provider = 'admin';
ALTER TABLE subscriptions DROP CONSTRAINT IF EXISTS subscriptions_provider_check;
ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_provider_check
    CHECK (provider IN ('razorpay', 'apple', 'google', 'revenuecat'));
