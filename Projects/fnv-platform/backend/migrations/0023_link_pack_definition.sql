-- ADR 0007 stage 4. What one unit of a channel's SKU amounts to belongs on the
-- LINK, not on the item's UOM map.
--
-- The item map is keyed by the marketplace's own wording, and two marketplaces
-- word the same pack differently: for the identical Kiran Watermelon, Blinkit
-- sends "1 unit (2 kg)" and Flipkart sends "1 unit". Keyed by wording those are
-- two conversions; one of them says nothing about weight at all, so the row
-- quarantines even though the pack is already known. Keyed by (channel, code)
-- there is exactly one answer and no spelling can change it.
--
-- pack_qty is expressed in the mapped item's base UOM: 2 on a kg item means one
-- ordered unit is 2 kg; 3 on a piece item means one ordered unit is 3 pieces.
-- NULL keeps the previous behaviour (resolve through items.uom_conversions), so
-- every existing link keeps working until someone pins it down.
ALTER TABLE item_channel_links ADD COLUMN pack_qty NUMERIC(14,3);

ALTER TABLE item_channel_links ADD CONSTRAINT item_channel_links_pack_qty_positive
    CHECK (pack_qty IS NULL OR pack_qty > 0);

COMMENT ON COLUMN item_channel_links.pack_qty IS
    'ADR 0007: how much of the mapped item''s base UOM one ordered unit of this '
    'channel SKU is. Set by a person when the SKU is mapped and never re-derived '
    'from a file, because the same pack is worded differently by each channel. '
    'NULL falls back to items.uom_conversions.';
