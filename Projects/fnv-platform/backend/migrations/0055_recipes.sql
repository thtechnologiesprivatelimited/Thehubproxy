-- Cut & Process: composite "basket" items assembled during packing.
--
-- A recipe — "Pooja Basket" — is its OWN item, with its own product code and
-- channel codes, so an indent line under that code is a basket order like any
-- other. What makes it a recipe is a bill of materials: the component items and
-- how much of each one basket holds (avocado 1 piece, apple 250 g, flower 50 g).
--
-- Two consequences the code enforces, not the schema:
--
--   * Purchasing explodes a basket into its components. The basket itself is
--     never bought — you buy the produce, mixed in with everything else the day
--     needs — so it does not appear on the buying list at all. Each basket
--     ordered adds (baskets x per-basket qty) to its components' demand.
--
--   * Packing keeps the basket whole. The packer is given "N x Pooja Basket"
--     with the recipe to assemble from, and packing one basket consumes its
--     components' graded stock (the bill of materials) and outputs the basket.

ALTER TABLE items ADD COLUMN is_recipe BOOLEAN NOT NULL DEFAULT false;

COMMENT ON COLUMN items.is_recipe IS
    'A Cut & Process basket: assembled during packing from recipe_components, never bought directly.';

-- One row per component of a recipe. qty is how much of the component one basket
-- holds, in `uom` (the component''s own unit or a convertible one — "250 g" for
-- an item counted in kg). A component is itself an ordinary item.
CREATE TABLE recipe_components (
    tenant_id         UUID NOT NULL REFERENCES tenants(id),
    recipe_item_id    UUID NOT NULL,
    component_item_id UUID NOT NULL,
    qty               NUMERIC(14,3) NOT NULL CHECK (qty > 0),
    uom               TEXT NOT NULL,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, recipe_item_id, component_item_id),
    FOREIGN KEY (tenant_id, recipe_item_id) REFERENCES items (tenant_id, id) ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, component_item_id) REFERENCES items (tenant_id, id),
    -- A basket cannot contain itself.
    CHECK (recipe_item_id <> component_item_id)
);

CREATE INDEX recipe_components_component ON recipe_components (tenant_id, component_item_id);

ALTER TABLE recipe_components ENABLE ROW LEVEL SECURITY;
ALTER TABLE recipe_components FORCE ROW LEVEL SECURITY;
CREATE POLICY recipe_components_tenant_isolation ON recipe_components
    USING (tenant_id = current_tenant() OR is_platform_op())
    WITH CHECK (tenant_id = current_tenant() OR is_platform_op());
