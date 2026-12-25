-- One thing to buy, several things to sell.
--
-- "Baby Potato 300 gm" and "Baby Potato 500 gm" are two marketplace SKUs and
-- two rows in items, because each carries its own Flipkart code, its own pack
-- size and its own price. At the mandi they are one sack of baby potatoes. The
-- buying list showed them as two lines, so a buyer stood in front of one pile
-- and ticked off two errands — and the day's real requirement for that produce
-- was never on screen as a single number.
--
-- It is not a rare shape: eleven products in this catalogue are split this way,
-- Onion across four SKUs and Tomato Local across three.
--
-- The grouping is DECLARED, never derived from the item name. Stripping the
-- trailing size off a label would happily file "Onion 425 gm" and
-- "Onion - Sambhar 500 gm" under one heading, and the mistake would not surface
-- until the wrong quantity had already been bought. It is the same rule the
-- rest of the system already follows about label text: countability comes from
-- base_uom and never from what a marketplace happened to call the pack.
--
-- Empty means ungrouped, which is every item until somebody says otherwise.
ALTER TABLE items ADD COLUMN buy_group TEXT NOT NULL DEFAULT '';

COMMENT ON COLUMN items.buy_group IS
    'Products bought together as one line. Empty = ungrouped. Declared in the '
    'admin, never inferred from name_en: a wrong merge is invisible until the '
    'buying is done.';

-- Members of a group are summed on the buying list, so they must agree on the
-- unit being summed. Kilos and pieces cannot be added, and a group that mixed
-- them would put a meaningless total in front of a buyer.
CREATE INDEX IF NOT EXISTS items_buy_group_idx
    ON items (tenant_id, buy_group) WHERE buy_group <> '';
