-- Dispatch window per channel, set by the seller.
-- The hardcoded map presented guesses as marketplace rules; real SLAs vary by
-- fulfilment type, category and seller tier, and being told you are on time
-- when you are late is worse than being told nothing.
ALTER TABLE channels ADD COLUMN IF NOT EXISTS sla_hours integer;
