-- FR-INV-04 (resolves Q-06 placeholder): per-item HSN code and GST rate, so the
-- tax invoice can render the HSN column and a real CGST/SGST tax summary instead
-- of the "pending configuration" stub. Default 0/'' means an unconfigured item
-- simply shows no GST until the operator sets its rate.
ALTER TABLE items ADD COLUMN IF NOT EXISTS hsn_code TEXT NOT NULL DEFAULT '';
ALTER TABLE items ADD COLUMN IF NOT EXISTS gst_rate NUMERIC(5,2) NOT NULL DEFAULT 0;
