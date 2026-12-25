-- Seller-derived risk counters (build plan step 4)
-- Additive: one new table. No existing data touched.

CREATE TABLE IF NOT EXISTS risk_signal_stats (
  tenant_id     text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  dimension     text NOT NULL,
  value         text NOT NULL,
  orders        integer NOT NULL DEFAULT 0,
  delivered     integer NOT NULL DEFAULT 0,
  rto           integer NOT NULL DEFAULT 0,
  cancelled     integer NOT NULL DEFAULT 0,
  ndr           integer NOT NULL DEFAULT 0,
  discrepancies integer NOT NULL DEFAULT 0,
  last_event_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, dimension, value)
);

CREATE INDEX IF NOT EXISTS risk_signal_stats_tenant_dim_idx
  ON risk_signal_stats (tenant_id, dimension);
