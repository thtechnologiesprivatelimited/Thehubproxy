-- Developer request #9: the driver can attach a photo or a note at delivery,
-- visible to Admin.
--
-- Proof of delivery, damage seen at the door, a store that would not take the
-- goods — today the driver records quantities and nothing else, so a disputed
-- delivery is one person's word a week later. The media pipeline already exists
-- for grading video and packing evidence; this points a receiving at it.
--
-- Both nullable: most deliveries need neither, and every receiving recorded
-- before this has neither.
ALTER TABLE receivings ADD COLUMN proof_media_id UUID;
ALTER TABLE receivings ADD COLUMN driver_note TEXT NOT NULL DEFAULT '';

ALTER TABLE receivings ADD CONSTRAINT receivings_proof_media_fk
    FOREIGN KEY (tenant_id, proof_media_id) REFERENCES media_assets (tenant_id, id);

COMMENT ON COLUMN receivings.proof_media_id IS
    'Photo or video the driver captured at the store (request #9). Served '
    'through the authenticated /media route, so it is role-scoped like every '
    'other evidence asset.';
COMMENT ON COLUMN receivings.driver_note IS
    'What the driver reported at the door — damage, a refusal, a store issue.';
