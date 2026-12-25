-- Retiring an item without orphaning its marketplace codes.
--
-- The catalogue consolidation retired 158 per-SKU items and left their channel
-- links and aliases pointing at the dead. The consequences were all silent:
-- every order carrying one of those codes quarantined, resolving it returned
-- "this code is already linked to a different item", and once auto-onboarding
-- existed the code created a SECOND item instead — which is how one watermelon
-- became four.
--
-- Recording what replaced an item lets deactivation move the codes across in
-- the same transaction, so a marketplace can keep sending the old code forever
-- and it keeps landing on the product actually being bought.
ALTER TABLE items ADD COLUMN IF NOT EXISTS replaced_by_item_id UUID;

-- Composite FK: a replacement must belong to the same tenant. Without the
-- tenant_id in the key this would be a cross-tenant hole.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'items_replaced_by_fk'
    ) THEN
        ALTER TABLE items
            ADD CONSTRAINT items_replaced_by_fk
            FOREIGN KEY (tenant_id, replaced_by_item_id)
            REFERENCES items (tenant_id, id);
    END IF;
END $$;

-- An item cannot replace itself; that would make the successor chain a loop.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'items_replaced_by_not_self'
    ) THEN
        ALTER TABLE items
            ADD CONSTRAINT items_replaced_by_not_self
            CHECK (replaced_by_item_id IS NULL OR replaced_by_item_id <> id);
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS items_replaced_by
    ON items (tenant_id, replaced_by_item_id) WHERE replaced_by_item_id IS NOT NULL;
