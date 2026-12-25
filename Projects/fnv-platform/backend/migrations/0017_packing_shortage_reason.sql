-- FR-PCK-05: wastage and shortage must carry DISTINCT reason codes. The
-- existing reason_code keeps the WASTAGE reason; shortage gets its own column.
ALTER TABLE packing_records ADD COLUMN IF NOT EXISTS shortage_reason_code TEXT NOT NULL DEFAULT '';
