-- What the buyer ACTUALLY bought, in the words they bought it in.
--
-- purchase_lines carries one (qty, uom) pair, and pur/entries.go overwrites the
-- unit as soon as a conversion applies: three trays of avocado are stored as
-- "60 piece" and the word "tray" is gone. That is right for stock — the ledger
-- has to hold one unit per item or nothing adds up — but it loses the only
-- description that matches the physical world.
--
-- It shows up at the gate. The gatekeeper is handed the stored figure and told
-- to receive 60 pieces, while what comes off the lorry is 3 trays and the
-- vendor's docket says 3 trays. Counting sixty avocados at 5am against a docket
-- that says three is precisely the miscount the gate exists to catch.
--
-- So both survive: the converted pair stays authoritative for stock, and this
-- pair records what was bought. NULL means they were the same and nothing was
-- converted, which is every line written before this migration.
ALTER TABLE purchase_lines
  ADD COLUMN entered_qty NUMERIC(14,3),
  ADD COLUMN entered_uom TEXT;

COMMENT ON COLUMN purchase_lines.entered_qty IS
  'Quantity as the buyer typed it, in entered_uom. NULL when no conversion was applied.';
COMMENT ON COLUMN purchase_lines.entered_uom IS
  'Unit the buyer bought in (tray, crate, sack). Display only — qty/uom remain '
  'authoritative for stock, because a container count cannot be split.';
