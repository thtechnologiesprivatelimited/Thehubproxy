-- Packing video metadata (build plan step 6)
-- Additive: one new table. Stores file IDs, never video content.

CREATE TABLE IF NOT EXISTS capture_videos (
  id               text PRIMARY KEY,
  tenant_id        text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  order_id         text NOT NULL REFERENCES orders(id)  ON DELETE CASCADE,
  provider         text NOT NULL,
  provider_file_id text,
  provider_path    text NOT NULL,
  marketplace      text,
  captured_at      timestamptz NOT NULL DEFAULT now(),
  size_bytes       integer,
  duration_ms      integer,
  is_flagged       boolean NOT NULL DEFAULT false,
  delete_after     timestamptz,
  deleted_at       timestamptz,
  status           text NOT NULL DEFAULT 'pending'
);

CREATE INDEX IF NOT EXISTS capture_videos_order_idx
  ON capture_videos (tenant_id, order_id);

CREATE INDEX IF NOT EXISTS capture_videos_retention_idx
  ON capture_videos (tenant_id, delete_after);
