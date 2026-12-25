-- Let a seller connect more than one account on the same marketplace.
-- Additive: one nullable column plus a unique index that tolerates nulls.
ALTER TABLE channels
  ADD COLUMN IF NOT EXISTS external_account_id text;

CREATE UNIQUE INDEX IF NOT EXISTS channels_tenant_type_account_unique
  ON channels (tenant_id, type, external_account_id);
