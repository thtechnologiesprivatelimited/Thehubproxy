-- Cost of goods snapshotted per order item, so historical margins stay fixed
-- when supplier prices change. Additive: two nullable columns.
ALTER TABLE order_items
  ADD COLUMN IF NOT EXISTS unit_cost   numeric(12,2),
  ADD COLUMN IF NOT EXISTS cost_source text;
