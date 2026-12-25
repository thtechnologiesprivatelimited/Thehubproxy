-- Base price and base unit, editable on the Pricing screen.
--
-- Base price is normally the purchaser's most recent rate for the item, per its
-- base unit, and base unit is the item's own. Both are now overridable here, the
-- same way pack size already is: a price may be worked out before an item has
-- ever been bought, or against a unit the pricing conversation uses rather than
-- the item's stock unit. NULL means "use the derived value" — the latest
-- purchase rate for the price, the item's base_uom for the unit — which is every
-- row until someone edits one.
ALTER TABLE pricing_inputs
  ADD COLUMN IF NOT EXISTS base_price NUMERIC(14,2),
  ADD COLUMN IF NOT EXISTS base_uom   TEXT;

COMMENT ON COLUMN pricing_inputs.base_price IS
    'Base price per base unit, overriding the purchaser''s latest rate. NULL uses the latest purchase rate.';
COMMENT ON COLUMN pricing_inputs.base_uom IS
    'Unit the base price and pack size are expressed in, overriding items.base_uom. NULL uses the item''s base unit.';
