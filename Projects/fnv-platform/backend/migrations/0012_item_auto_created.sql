-- Items the importer created on its own, from a marketplace code nobody had
-- mapped yet.
--
-- The importer can derive kilograms-per-pack from the UOM string a marketplace
-- sends ("3Units(350-380g)"), so it can onboard an unknown code without a human
-- typing a conversion. What it cannot know is whether the product belongs in
-- this catalogue at all — a Flipkart indent carries pooja flowers alongside the
-- fruit and veg. This flag marks those rows for review so an auto-created item
-- is never mistaken for one somebody deliberately set up.
ALTER TABLE items ADD COLUMN IF NOT EXISTS auto_created BOOLEAN NOT NULL DEFAULT FALSE;

-- Reviewing is a "show me what arrived by itself" query, and the flag is rare
-- and highly selective, so it earns a partial index.
CREATE INDEX IF NOT EXISTS items_auto_created
    ON items (tenant_id) WHERE auto_created;
