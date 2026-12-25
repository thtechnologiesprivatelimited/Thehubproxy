-- Seller-owned cloud storage connections (build plan step 5)
-- Additive: one new table. No existing data touched.

CREATE TABLE IF NOT EXISTS storage_connections (
  id            text PRIMARY KEY,
  tenant_id     text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  provider      text NOT NULL,
  credentials   jsonb,
  account_email text,
  is_default    boolean NOT NULL DEFAULT false,
  status        text NOT NULL DEFAULT 'connected',
  last_error    text,
  connected_at  timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT storage_connections_tenant_provider UNIQUE (tenant_id, provider)
);
