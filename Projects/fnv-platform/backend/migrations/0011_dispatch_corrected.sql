-- M12 DSP: a confirmed dispatch may be corrected by an Admin — a compensating
-- reversal of everything it posted to the ledger (FR-DSP-09). The 'corrected'
-- state joins draft/confirmed so the trip is visibly voided after correction.

ALTER TABLE dispatches DROP CONSTRAINT dispatches_status_check;
ALTER TABLE dispatches ADD CONSTRAINT dispatches_status_check
    CHECK (status IN ('draft', 'confirmed', 'corrected'));
