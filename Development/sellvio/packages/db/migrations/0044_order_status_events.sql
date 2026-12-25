-- Order status timeline (build plan step 2)
-- Additive: one new append-only table. No existing data touched.

CREATE TABLE IF NOT EXISTS order_status_events (
  id          text PRIMARY KEY,
  tenant_id   text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  order_id    text NOT NULL REFERENCES orders(id)  ON DELETE CASCADE,
  status      text NOT NULL,
  normalized  text,
  source      text NOT NULL,
  source_ref  text,
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  raw         jsonb
);

CREATE INDEX IF NOT EXISTS order_status_events_order_idx
  ON order_status_events (tenant_id, order_id, occurred_at);

CREATE INDEX IF NOT EXISTS order_status_events_tenant_source_idx
  ON order_status_events (tenant_id, source, occurred_at);
