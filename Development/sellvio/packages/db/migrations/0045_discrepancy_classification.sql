-- Discrepancy classification (build plan step 3)
-- Additive: one enum, four nullable columns. No existing data touched.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'discrepancy_type') THEN
    CREATE TYPE discrepancy_type AS ENUM (
      'return_not_received',
      'unauthorized_deduction',
      'order_status_conflict',
      'payment_amount_mismatch',
      'unclassified'
    );
  END IF;
END $$;

ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS discrepancy_type       discrepancy_type,
  ADD COLUMN IF NOT EXISTS discrepancy_reasons    text,
  ADD COLUMN IF NOT EXISTS classified_at          timestamptz,
  ADD COLUMN IF NOT EXISTS classification_source  text;

CREATE INDEX IF NOT EXISTS payments_tenant_discrepancy_type_idx
  ON payments (tenant_id, discrepancy_type);
