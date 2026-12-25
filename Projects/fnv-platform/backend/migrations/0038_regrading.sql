-- Re-grading: produce that deteriorates after it has been graded.
--
-- Grading splits a receipt once, on the day it arrives. Nothing until now could
-- express what happens next — Grade A that sits two days and becomes Grade B,
-- or becomes nothing at all. The only route was two separate stock adjustments,
-- "-50 from A" and "+50 to B", with nothing linking them, no evidence, and no
-- reference to the batch they came from. Two independent movements that happen
-- to cancel out are not a record of anything.
--
-- The existing correction flow is NOT this. correctGrading re-splits the same
-- batch on the same day and cannot change the total; it exists for "I typed it
-- wrong this morning". Widening it to cover deterioration would conflate a typo
-- with a physical change, and the reports could no longer tell them apart.
--
-- So a re-grade is its own record, and like everything else here it moves stock
-- by POSTING rather than by editing: -X from the grade it left, +X to the grade
-- it became, in one transaction, with a reason nobody can skip.
CREATE TABLE regrade_records (
    tenant_id  UUID NOT NULL REFERENCES tenants(id),
    id         UUID NOT NULL,
    item_id    UUID NOT NULL,
    from_grade TEXT NOT NULL CHECK (from_grade IN ('A', 'B', 'U')),
    -- 'reject' is not a stock account: produce that becomes waste leaves the
    -- ledger entirely and is recorded in wastage_records, exactly as grading
    -- does with its reject quantity.
    to_grade   TEXT NOT NULL CHECK (to_grade IN ('A', 'B', 'U', 'reject')),
    qty        NUMERIC(14,3) NOT NULL CHECK (qty > 0),
    reason     TEXT NOT NULL,
    created_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, item_id) REFERENCES items (tenant_id, id),
    -- Moving a grade to itself is not a movement.
    CONSTRAINT regrade_records_moves CHECK (from_grade <> to_grade)
);
CREATE INDEX regrade_records_item ON regrade_records (tenant_id, item_id, created_at);

ALTER TABLE regrade_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE regrade_records FORCE ROW LEVEL SECURITY;
CREATE POLICY regrade_records_tenant ON regrade_records
    USING (tenant_id = current_tenant() OR is_platform_op())
    WITH CHECK (tenant_id = current_tenant() OR is_platform_op());

-- Produce that re-grades all the way to waste leaves stock the same way
-- grading's reject does, so it has to be nameable as a wastage source.
ALTER TABLE wastage_records DROP CONSTRAINT wastage_records_source_check;
ALTER TABLE wastage_records ADD CONSTRAINT wastage_records_source_check
    CHECK (source IN ('grading', 'packing', 'rtv', 'regrade'));
