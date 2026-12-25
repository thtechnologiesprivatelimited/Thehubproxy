-- Returns carried a `restockable` flag that the UI showed and nothing acted on:
-- goods came back, the seller saw "restockable", and the unit never re-entered
-- stock. Availability drifted below reality on every return, which is the
-- underselling half of the stock-mismatch problem.
--
-- restocked_at makes the put-back explicit and idempotent, so flipping a return
-- through its statuses cannot add the same unit twice.
ALTER TABLE returns ADD COLUMN IF NOT EXISTS restocked_at timestamptz;
ALTER TABLE returns ADD COLUMN IF NOT EXISTS restock_condition text;
