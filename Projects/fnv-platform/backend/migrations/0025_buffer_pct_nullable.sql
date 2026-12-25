-- "Buy a bit extra" needs somewhere to live that is not every item.
--
-- items.buffer_pct was NOT NULL DEFAULT 0, so an item that nobody had thought
-- about was indistinguishable from an item deliberately set to no buffer. The
-- tenant knob `default_buffer_pct` has existed in the config struct and in the
-- Settings screen since FR-TEN-04 — with a comment asserting that `pur`
-- consumes it — but nothing ever read it, so the number an operator typed there
-- changed nothing at all.
--
-- Make the column nullable so NULL means "use the tenant default" and 0 means
-- "this item deliberately gets none".
ALTER TABLE items ALTER COLUMN buffer_pct DROP NOT NULL;

-- Every 0 in the estate today is the column default, not a decision: on the
-- reference tenant 119 of 121 active items sit at 0 having never been edited,
-- and the two non-zero values were set by hand. Treat 0 as "not set".
--
-- Behaviourally a no-op until somebody sets a tenant default: the fallback of
-- an unset default is still 0.
UPDATE items SET buffer_pct = NULL WHERE buffer_pct = 0;

COMMENT ON COLUMN items.buffer_pct IS
    'Extra to buy above demand, percent. NULL falls back to the tenant''s '
    'default_buffer_pct; 0 means this item deliberately gets no buffer.';
