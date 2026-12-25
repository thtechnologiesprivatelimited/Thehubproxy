-- The pack size the price is computed against, editable on the Pricing screen.
--
-- Seeded from the channel link, but overridable: the link's figure is what the
-- marketplace orders in, and a price may be worked out against a different
-- pack. NULL means "use the link's", which is every row until someone edits one.
ALTER TABLE pricing_inputs
  ADD COLUMN IF NOT EXISTS pack_qty NUMERIC(14,3);

COMMENT ON COLUMN pricing_inputs.pack_qty IS
    'Base units per pack, overriding item_channel_links.pack_qty. NULL uses the link.';
