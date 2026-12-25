-- Developer request #8: the supervisor re-verifies every item before a trip is
-- confirmed out.
--
-- Confirmation is the point of no return — it debits the packed stock and the
-- van leaves — and until now it was a single button over a list nobody had to
-- look at. A per-line stamp makes "I checked this" a recorded act rather than
-- an assumption, and lets confirmation refuse a trip where something was
-- skipped.
--
-- Deliberately per line rather than one flag on the dispatch: a trip is
-- verified because each of its items was, and a single tick over twenty lines
-- is the box-checking this is meant to replace.
ALTER TABLE dispatch_lines ADD COLUMN verified_at TIMESTAMPTZ;
ALTER TABLE dispatch_lines ADD COLUMN verified_by UUID;

-- Lines dispatched before this shipped were never verified and cannot be
-- retro-fitted honestly. Their trips are already confirmed, so the check below
-- only ever applies to trips confirmed from now on.
COMMENT ON COLUMN dispatch_lines.verified_at IS
    'When the supervisor confirmed this line''s contents at loading (request '
    '#8). NULL means unverified: confirmation refuses while any line is NULL.';
