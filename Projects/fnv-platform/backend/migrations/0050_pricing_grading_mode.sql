-- Grading takes rupees as well as a percentage.
--
-- It behaves exactly like the vendor margin: 10 with mode 'inr' is ₹10 on the
-- pack, 10 with 'pct' is 10% on the material cost. Both are markups — added,
-- never a yield deduction.
--
-- Pricing stays keyed on the CHANNEL LINK. One item sells the same produce as
-- several marketplace SKUs with different pack sizes and different codes, and
-- the landed price of each is genuinely different; collapsing them to one row
-- per item would have to pick a pack size and be wrong about the rest.
ALTER TABLE pricing_inputs
  ADD COLUMN IF NOT EXISTS grading_mode TEXT NOT NULL DEFAULT 'pct'
      CHECK (grading_mode IN ('pct', 'inr'));

COMMENT ON COLUMN pricing_inputs.grading_mode IS
    'Whether grading_pct is a percentage of material cost or flat rupees per pack.';
