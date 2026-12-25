-- FR-PUR-13 applies to stock-in as well as purchase entry: a receipt outside
-- the item's plausible rate band or over its single-entry maximum must be
-- explicitly confirmed, and the confirmation must be RECORDED so the entry can
-- be flagged for Admin review. purchase_lines already carries this; stock_ins
-- had nowhere to put it, so the check could not be enforced at all.
ALTER TABLE stock_ins ADD COLUMN deviation JSONB;

COMMENT ON COLUMN stock_ins.deviation IS
  'FR-PUR-13: {deviations: [...], confirmedBy: <user id>} when the operator '
  'confirmed an out-of-band receipt; NULL for an ordinary one.';
