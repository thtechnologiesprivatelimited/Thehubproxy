-- Finish what 0025 started: stop the column default re-disabling the buffer.
--
-- 0025 made items.buffer_pct nullable so NULL means "use the tenant's
-- default_buffer_pct" and 0 means "this item deliberately gets none", and it
-- backfilled the existing 0s to NULL. It did not drop DEFAULT 0.
--
-- ind/quarantine.go's item INSERT does not list buffer_pct — mapping a
-- marketplace code is not the moment to decide a buying buffer — so every item
-- created since 0025 took the default and landed on an explicit 0. The plan
-- generator reads `case buffer != nil` first, so that 0 beats the tenant
-- default. The result: an operator sets a tenant buffer, and it silently
-- applies to nothing.
--
-- Measured on the preview tenant 2026-08-07: all 14 items at buffer_pct 0.000,
-- tenant default_buffer_pct "0", and avocado ordered 32 / bought 27 / packed 27
-- with a measured 5.556% grading loss and no allowance for it anywhere.

ALTER TABLE items ALTER COLUMN buffer_pct DROP DEFAULT;

-- The same repair as 0025, for the rows created between then and now. The
-- reasoning is unchanged and still verifiable: these 0s are the column default,
-- not a decision — the admin form sends "" for an untouched field, which the
-- API stores as NULL, so a genuine "no buffer for this item" is written as 0
-- only by someone typing the digit.
UPDATE items SET buffer_pct = NULL WHERE buffer_pct = 0;

COMMENT ON COLUMN items.buffer_pct IS
    'Extra to buy above demand, percent. NULL falls back to the tenant''s '
    'default_buffer_pct; 0 means this item deliberately gets no buffer. '
    'No column default on purpose — see 0044.';
