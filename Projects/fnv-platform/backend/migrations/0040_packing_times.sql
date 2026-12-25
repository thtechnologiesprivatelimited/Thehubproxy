-- When packing started, and when it finished.
--
-- work_orders has carried created_at and updated_at since the beginning and
-- neither answers the question. created_at is when the plan was generated,
-- which on a normal morning is before anybody has touched a crate. updated_at
-- is worse than useless here: the roll-up that flips a work order to 'done'
-- does not set it, so the one transition that matters leaves no mark at all.
--
-- packing_records.ts looks like a substitute and is not. MAX(ts) is the last
-- time somebody packed something, which is only the completion time when the
-- line was finished — a work order abandoned short of target has a last-pack
-- time and never reached 'done'. Deriving completion from it would produce a
-- number that looks right and quietly lies on exactly the days worth asking
-- about.
--
-- So they are stamped explicitly, on the transitions themselves.
ALTER TABLE work_orders ADD COLUMN started_at   TIMESTAMPTZ;
ALTER TABLE work_orders ADD COLUMN completed_at TIMESTAMPTZ;

-- A day that finished before it began is a bug, not data.
ALTER TABLE work_orders ADD CONSTRAINT work_orders_finish_after_start
    CHECK (completed_at IS NULL OR started_at IS NULL OR completed_at >= started_at);

-- Existing rows keep NULL rather than being back-filled from packing_records.
-- Inventing a start for work that finished last week would put a fabricated
-- number on a report somebody might act on; "we did not measure this" is the
-- honest answer and reads as a blank.
COMMENT ON COLUMN work_orders.started_at IS
    'First packing activity on this work order. NULL for orders that predate '
    'migration 0040 — deliberately not back-filled from packing_records, whose '
    'MAX(ts) is last activity rather than completion.';
