-- Settlement CSV ingestion (build plan step 1)
-- Additive only: one new table, one new nullable column. No data is touched.

ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS settlement_ref text;

CREATE TABLE IF NOT EXISTS payment_line_items (
  id             text PRIMARY KEY,
  tenant_id      text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  payment_id     text NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  order_id       text NOT NULL REFERENCES orders(id)  ON DELETE CASCADE,
  kind           text NOT NULL,
  label          text NOT NULL,
  amount         numeric(12,2) NOT NULL,
  is_expected    boolean NOT NULL DEFAULT true,
  source         text NOT NULL DEFAULT 'settlement_csv',
  settlement_ref text,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS payment_line_items_tenant_payment_idx
  ON payment_line_items (tenant_id, payment_id);

CREATE INDEX IF NOT EXISTS payment_line_items_order_idx
  ON payment_line_items (order_id);
