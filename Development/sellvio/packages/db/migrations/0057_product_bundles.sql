-- Combo packs had no representation at all: a "pack of 3" was a product with
-- its own stock number, so selling one deducted one unit of the combo and
-- nothing of what was actually in the box. Sellable stock drifted from real
-- stock on every combo sale, silently and in the direction that oversells.
--
-- A product with rows here is a bundle. Its own inventory row is ignored for
-- availability; what it can sell is derived from its components.
CREATE TABLE IF NOT EXISTS product_components (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  parent_product_id text NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  component_product_id text NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  quantity integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- One row per component per bundle; quantity carries the count.
CREATE UNIQUE INDEX IF NOT EXISTS product_components_parent_component_unique
  ON product_components (parent_product_id, component_product_id);

CREATE INDEX IF NOT EXISTS product_components_tenant_parent_idx
  ON product_components (tenant_id, parent_product_id);

-- Needed to find every bundle affected when one component's stock moves.
CREATE INDEX IF NOT EXISTS product_components_tenant_component_idx
  ON product_components (tenant_id, component_product_id);
