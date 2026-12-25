-- The tolerance belongs beside the weight it is a tolerance ON.
--
-- 0043 moved nominal_pack_weight onto item_channel_links, arguing that one
-- figure cannot describe the same produce on two marketplaces. It left
-- weight_variance_pct on the item — so the check is now "this channel's nominal
-- weight, plus or minus the OTHER channel's tolerance too", which is not a
-- check either marketplace asked for.
--
-- Bottle gourd, from the real 2026-08 indents:
--
--     Blinkit    1 unit (400-600 gm)   500 g nominal, ±20%
--     Flipkart   475-525 g             500 g nominal, ±5%
--
-- Same nominal, and the tolerances differ fourfold. Set the item to 20% and
-- Flipkart's tight spec is never enforced — a gourd 100 g under passes. Set it
-- to 5% and most legitimate Blinkit gourds are flagged, which teaches the floor
-- to dismiss the warning, taking the real ones with it.
--
-- A packing work order is scoped to one store and one channel, so the packer is
-- always working to a single marketplace's spec. The tolerance is a per-channel
-- fact and belongs where the other per-channel facts are.
--
-- NULL means "no per-channel figure", and the item's own is used — so nothing
-- changes for the many items whose spec is the same everywhere.

ALTER TABLE item_channel_links
    ADD COLUMN IF NOT EXISTS weight_variance_pct NUMERIC(6,3);

COMMENT ON COLUMN item_channel_links.weight_variance_pct IS
    'How far a packed pack of THIS channel''s SKU may stray from its nominal '
    'weight, percent. NULL falls back to items.weight_variance_pct.';
