-- Developer request #6: a gate step between the purchase and stock.
--
-- Today a buyer records what they bought and the same figure walks straight
-- into stock. Nothing physically checks it, so a buyer who records the full
-- list and buys less is invisible: the ledger, the vendor's khata and the day's
-- availability all agree with each other and all disagree with the warehouse.
-- That is the skimming the client asked us to stop.
--
-- So stock-in gets a checkpoint. Someone at goods-in counts what actually
-- arrived, optionally photographs it or the vendor's invoice, and only then can
-- the stock-in be confirmed.
--
-- Two decisions worth recording, because both could reasonably have gone the
-- other way:
--
-- 1. THE GATED QUANTITY IS THE ONE THAT ENTERS STOCK. If 90 kg arrived against
--    100 kg recorded, stock becomes 90 and the vendor is owed for 90 — because
--    a ledger that says 100 when 90 is on the floor is worse than no gate at
--    all. The 10 kg gap is not silently absorbed: it is stored, flagged, and
--    put in front of the Admin. Where the gate confirms the recorded figure —
--    which is nearly every receipt — nothing changes.
--
-- 2. THE GATE IS RECORDED ONCE. A gate that can be re-entered lets somebody
--    verify 90, notice the flag, and re-verify 100 to clear it, which is the
--    exact hole the feature exists to close. A genuine mis-count is corrected
--    by an Admin through the audited stock-adjustment path, which is already
--    built and already leaves a trail.
ALTER TABLE stock_ins ADD COLUMN gate_verified_qty NUMERIC(14,3);
ALTER TABLE stock_ins ADD COLUMN gate_recorded_qty NUMERIC(14,3);
ALTER TABLE stock_ins ADD COLUMN gate_proof_media_id UUID;
ALTER TABLE stock_ins ADD COLUMN gate_by UUID;
ALTER TABLE stock_ins ADD COLUMN gate_at TIMESTAMPTZ;
ALTER TABLE stock_ins ADD COLUMN gate_note TEXT NOT NULL DEFAULT '';

ALTER TABLE stock_ins ADD CONSTRAINT stock_ins_gate_proof_fk
    FOREIGN KEY (tenant_id, gate_proof_media_id) REFERENCES media_assets (tenant_id, id);

-- gate_at is the single "has this been gated" flag; the rest travel with it.
ALTER TABLE stock_ins ADD CONSTRAINT stock_ins_gate_complete
    CHECK ((gate_at IS NULL AND gate_verified_qty IS NULL AND gate_by IS NULL)
        OR (gate_at IS NOT NULL AND gate_verified_qty IS NOT NULL AND gate_by IS NOT NULL));

-- The Admin's flag list is "gated receipts where the counts disagree", so it is
-- read far more often than it is written.
CREATE INDEX stock_ins_gate_mismatch ON stock_ins (tenant_id, fulfilment_date)
    WHERE gate_at IS NOT NULL AND gate_verified_qty IS DISTINCT FROM gate_recorded_qty;

-- Receipts confirmed BEFORE this shipped were never gated and cannot be
-- retrospectively verified — nobody can go back and count last week's tomatoes.
-- They are left with a NULL gate rather than being back-filled with a fiction,
-- and the confirm guard only applies to drafts, so no in-flight receipt is
-- stranded by the deploy.
COMMENT ON COLUMN stock_ins.gate_verified_qty IS
    'What was physically counted at goods-in (request #6). This is the quantity '
    'that enters stock; gate_recorded_qty keeps what the buyer had claimed.';
COMMENT ON COLUMN stock_ins.gate_recorded_qty IS
    'The quantity as recorded before the gate. Kept so the discrepancy survives '
    'even though qty is corrected to what actually arrived.';
COMMENT ON COLUMN stock_ins.gate_proof_media_id IS
    'Photo of the goods or the vendor invoice. Served only through the '
    'Admin-scoped stock-in proof route, never the general media route.';
