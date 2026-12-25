-- Packing wastage/shortage evidence: a photo or short video the packer attaches
-- when a pack run comes up short or produces waste, so the admin can review the
-- reason rather than trusting a bare number. Nullable — only present when the
-- packer chose to back the waste/shortage with evidence.
ALTER TABLE packing_records ADD COLUMN media_id UUID;

ALTER TABLE packing_records
    ADD CONSTRAINT packing_records_media_fk
    FOREIGN KEY (tenant_id, media_id) REFERENCES media_assets (tenant_id, id);
