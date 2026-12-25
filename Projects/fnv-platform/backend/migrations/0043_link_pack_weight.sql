-- What one ordered pack weighs, per marketplace.
--
-- The item already carries a nominal pack weight, used for one thing: the
-- packing screen flags a packed weight that falls outside nominal ± variance.
-- But it is ONE figure on the item, and the marketplaces do not agree — for the
-- same avocado Blinkit sells "1 piece (150-200 g)" and Flipkart "1.0Units
-- (140-170g)". A single number covering both needs a tolerance wide enough to
-- flag nothing, which is a check in name only.
--
-- Packing work orders are already scoped per store AND channel, so the packer
-- is packing for one marketplace at a time. The weight belongs on the link,
-- beside pack_qty, where every other per-channel fact already lives.
--
-- NULL means "no per-channel figure" and the item's own is used, so nothing
-- changes for the many items whose packs are the same everywhere.
ALTER TABLE item_channel_links
    ADD COLUMN IF NOT EXISTS nominal_pack_weight NUMERIC(10,3);

COMMENT ON COLUMN item_channel_links.nominal_pack_weight IS
    'Typical weight in kg of one ordered pack of THIS channel''s SKU. NULL falls back to items.nominal_pack_weight.';
