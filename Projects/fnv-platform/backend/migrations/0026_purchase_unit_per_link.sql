-- One item, several purchase units (supersedes ADR 0007 decision 2).
--
-- ADR 0007 said a product bought two ways becomes two item rows joined by a
-- display-only product group. In use that is the wrong shape: the operator
-- thinks "this is Green Chilli, Blinkit orders it by the piece and Flipkart by
-- the kilo", not "these are two chillies". So the item stays ONE row and the
-- unit hangs off the mapping.
--
-- Which unit a channel's SKU feeds is chosen by a person when the code is
-- mapped — never derived from the file's wording, for the reason stage 4
-- already records: Blinkit sends "1 unit (2 kg)" for the pack Flipkart calls
-- "1 unit". The choice is genuinely a business one, not a parsing one:
--   * "buy it in kg"     -> purchase_uom = 'kg',    pack_qty = the pack WEIGHT
--   * "buy it in pieces" -> purchase_uom = 'piece', pack_qty = the pack COUNT
-- so pack_qty (added in 0023) keeps its meaning: how much of purchase_uom one
-- ordered unit is.
--
-- NULL means "this SKU feeds the item's own base_uom", which is what every
-- existing link does today, so nothing changes until somebody chooses.
ALTER TABLE item_channel_links ADD COLUMN purchase_uom TEXT;

ALTER TABLE item_channel_links ADD CONSTRAINT item_channel_links_purchase_uom_check
    CHECK (purchase_uom IS NULL OR purchase_uom IN ('kg', 'piece', 'pack'));

COMMENT ON COLUMN item_channel_links.purchase_uom IS
    'ADR 0007 rev 2: the unit this channel SKU''s demand is bought in. NULL '
    'falls back to the item''s base_uom. pack_qty is expressed in THIS unit.';

-- The demand row records the unit it landed in, so the buy list can group by it
-- without re-deriving anything from a link that may since have been re-pointed.
ALTER TABLE po_lines ADD COLUMN purchase_uom TEXT NOT NULL DEFAULT '';

COMMENT ON COLUMN po_lines.purchase_uom IS
    'Unit this line''s base_qty is denominated in. Empty means the item''s '
    'base_uom, which is every line imported before ADR 0007 rev 2.';

-- The buy list is one line per item PER UNIT. Without the unit in the key the
-- kg and the piece demand for one item overwrite each other and whichever
-- generated last silently wins.
ALTER TABLE purchase_plan_lines ADD COLUMN purchase_uom TEXT NOT NULL DEFAULT '';

ALTER TABLE purchase_plan_lines
    DROP CONSTRAINT purchase_plan_lines_tenant_id_fulfilment_date_item_id_key;

ALTER TABLE purchase_plan_lines
    ADD CONSTRAINT purchase_plan_lines_tenant_date_item_uom_key
    UNIQUE (tenant_id, fulfilment_date, item_id, purchase_uom);

COMMENT ON COLUMN purchase_plan_lines.purchase_uom IS
    'Unit this buy line is in. One item can have several, e.g. Green Chilli '
    'bought as both kg and pieces. Empty means the item''s base_uom.';
