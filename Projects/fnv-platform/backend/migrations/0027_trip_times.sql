-- Developer request #10: record when the driver left and when they came back.
--
-- The dispatch already has confirmed_at, but that is the send-off decision, not
-- the wheels leaving — a trip confirmed at 05:00 and driven at 06:30 looks the
-- same. Two explicit timestamps, set by the driver, so trip duration is a fact
-- rather than an inference from an unrelated event.
--
-- Both nullable: a trip in progress has departed but not returned, and every
-- trip recorded before this has neither.
ALTER TABLE dispatches ADD COLUMN departed_at TIMESTAMPTZ;
ALTER TABLE dispatches ADD COLUMN returned_at TIMESTAMPTZ;

ALTER TABLE dispatches ADD CONSTRAINT dispatches_return_after_departure
    CHECK (returned_at IS NULL OR departed_at IS NULL OR returned_at >= departed_at);

COMMENT ON COLUMN dispatches.departed_at IS
    'When the vehicle actually left, set by the driver. Distinct from '
    'confirmed_at, which is when the supervisor signed the trip off.';
COMMENT ON COLUMN dispatches.returned_at IS
    'When the driver reported back. NULL while the trip is still out.';
