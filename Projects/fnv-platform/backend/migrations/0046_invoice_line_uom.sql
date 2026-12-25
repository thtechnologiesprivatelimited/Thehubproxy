-- An invoice line printed a bare quantity and a bare rate with no unit, and the
-- two were in DIFFERENT units: rate came from po_lines.rate, which the
-- marketplace quotes per ORDER PACK ("Dasheri Mango, 2 pieces, Rate 46"), while
-- the quantity came from dispatch_lines.qty, which the warehouse records in the
-- item's BASE unit (pieces, kg). Multiplying them is off by exactly pack_qty.
--
-- Both directions were live: 38 of 56 Blinkit links have pack_qty < 1 (a 250 g
-- pack billed against kg under-bills 4x); 11 have pack_qty > 1 (a 2-piece pack
-- billed against pieces over-bills 2x). Only 7 were accidentally correct.
--
-- The line now carries the unit it is billed in, so the number, the rate and
-- the printed document agree, and so a reader can tell packs from kilos.
ALTER TABLE invoice_lines
  ADD COLUMN uom      text NOT NULL DEFAULT '',
  ADD COLUMN pack_qty numeric(14,3);

COMMENT ON COLUMN invoice_lines.uom IS
  'Unit every quantity on this line is expressed in — the unit the rate is quoted in.';
COMMENT ON COLUMN invoice_lines.pack_qty IS
  'Base units per billed unit, used to convert. NULL/1 means the line bills in the base unit.';
