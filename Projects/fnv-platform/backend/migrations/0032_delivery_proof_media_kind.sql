-- Developer request #9: the driver's photo at the door needs its own media
-- kind.
--
-- media_assets.kind is CHECK-constrained, and every existing value belongs to
-- somebody else's flow — 'photo' is packing evidence, 'kyc' is a driver's
-- licence. Reusing one of those would make the two indistinguishable in the
-- store and in any future retention or access rule, which matters most for
-- exactly the two kinds a delivery photo could be confused with.
--
-- A distinct kind also keeps the narrow upload route honest: it writes this
-- value and no other, so a driver cannot produce a KYC asset.
ALTER TABLE media_assets DROP CONSTRAINT IF EXISTS media_assets_kind_check;
ALTER TABLE media_assets ADD CONSTRAINT media_assets_kind_check
    CHECK (kind IN ('wastage_video', 'kyc', 'photo', 'label_pdf', 'invoice_pdf', 'delivery_proof'));

COMMENT ON COLUMN media_assets.kind IS
    'What the asset is evidence of. delivery_proof is written only by the '
    'dispatch-scoped upload a driver may call for their own trip (request #9); '
    'it is deliberately distinct from kyc, which drivers must never write.';
