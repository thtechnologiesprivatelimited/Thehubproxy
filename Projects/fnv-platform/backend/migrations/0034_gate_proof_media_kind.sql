-- Developer request #6: the goods-in gate photo needs its own media kind.
--
-- Same reasoning as delivery_proof in 0032: every existing kind belongs to
-- another flow, and 'photo' or 'kyc' would make gate evidence indistinguishable
-- from packing evidence or a driver's licence in the store and in any future
-- retention or access rule. This one matters more than most — it is evidence in
-- a theft control, and it is the only kind that is Admin-only to read.
ALTER TABLE media_assets DROP CONSTRAINT IF EXISTS media_assets_kind_check;
ALTER TABLE media_assets ADD CONSTRAINT media_assets_kind_check
    CHECK (kind IN ('wastage_video', 'kyc', 'photo', 'label_pdf', 'invoice_pdf',
                    'delivery_proof', 'gate_proof'));

COMMENT ON COLUMN media_assets.kind IS
    'What the asset is evidence of. gate_proof is written only by the goods-in '
    'gate (request #6) and is served ONLY through the Admin-scoped stock-in '
    'proof route — never the general /media route, which a Supervisor can read.';
