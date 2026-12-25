-- FR-PCK-02: the packer's work order must carry "labeling instructions with
-- channel and store, dispatch prep notes". Channel and store were already on
-- the line (channel was simply never returned); the prep notes had nowhere to
-- live, so a supervisor could not tell a packer anything the schema did not
-- already have a column for.
--
-- Per line rather than per work order: prep instructions are about what is
-- being packed for whom ("double-bag for Blinkit", "this store wants 6-packs"),
-- and a work order spans several items and stores.
ALTER TABLE work_order_lines ADD COLUMN prep_notes TEXT NOT NULL DEFAULT '';

COMMENT ON COLUMN work_order_lines.prep_notes IS
  'FR-PCK-02: free-text labeling/dispatch prep instructions shown to the packer.';
