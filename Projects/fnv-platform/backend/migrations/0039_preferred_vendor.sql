-- The vendor an item is normally bought from.
--
-- item_vendors has been a flat set since request #4: this vendor supplies this
-- item, unordered, with no notion of a usual one. That is enough to FILTER a
-- picker but not to answer "who do we normally buy this from", which is what
-- makes a mandi run fast — the same trader supplies twenty lines, and the buyer
-- should not choose them twenty times.
--
-- A flag rather than a rank. Ranking implies a fallback order nobody maintains,
-- and the honest answer here is binary: there is a usual supplier, or there is
-- not. Manual selection still overrides it every time, exactly as before.
ALTER TABLE item_vendors ADD COLUMN is_preferred BOOLEAN NOT NULL DEFAULT FALSE;

-- One usual supplier per item, enforced rather than merely intended: two rows
-- both claiming to be preferred is a state no screen could resolve.
CREATE UNIQUE INDEX item_vendors_one_preferred
    ON item_vendors (tenant_id, item_id) WHERE is_preferred;
