-- Why a dispatch line left without being scanned.
--
-- The gate scan is now what confirmation waits on, rather than an office tick
-- (see dsp/verify.go). A barcode can be torn, soaked or missing, and refusing to
-- move the van over one would teach people to stop scanning rather than to scan
-- — so a line may still go, provided somebody says why.
--
-- The reason lives on the line, not in the audit log alone, because the person
-- who needs it is looking at the trip: "three items went unscanned last Tuesday"
-- is only useful next to which items and whose decision it was.
ALTER TABLE dispatch_lines ADD COLUMN IF NOT EXISTS verify_reason TEXT;

COMMENT ON COLUMN dispatch_lines.verify_reason IS
    'Why this line was sent without a gate scan. NULL when it was scanned normally.';
