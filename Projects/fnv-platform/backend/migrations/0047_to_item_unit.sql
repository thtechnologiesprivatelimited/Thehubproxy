-- po_lines.base_qty is denominated in that line's purchase_uom (see 0026's own
-- COMMENT), NOT in the item's base unit. Seven queries summed it and then
-- compared or divided the result against a base-unit figure — ledger balances,
-- dispatch_lines.qty, packing quantities — so for any item ordered in two units
-- on one day they were adding pieces to kilograms.
--
-- On 2026-08-08 that is three real items: Dasheri Mango (6.5 kg + 196 piece),
-- Langra Mango (14 kg + 30 piece) and Drumstick 250 g (4.5 kg + 8 piece).
--
-- The conversion lives here, once, so those seven call sites cannot drift apart
-- the way the countability check did before internal/platform/uom existed. It
-- mirrors uom.ToItemUnit in Go, including the case-insensitive key match.
--
-- Returns NULL when nothing on the item can express the unit. NULL is the point:
-- SUM ignores it, so an unconvertible line drops out and shows up as unmet
-- demand, rather than being silently counted at a factor of 1 — which is how a
-- piece count came to be treated as a weight in the first place.
CREATE OR REPLACE FUNCTION to_item_unit(
    qty         NUMERIC,
    from_uom    TEXT,
    base_uom    TEXT,
    conversions JSONB
) RETURNS NUMERIC
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
AS $$
DECLARE
    factor NUMERIC;
BEGIN
    IF qty IS NULL THEN
        RETURN NULL;
    END IF;
    -- Empty purchase_uom means "the item's own unit" — every line imported
    -- before ADR 0007 rev 2.
    IF from_uom IS NULL OR from_uom = '' OR lower(from_uom) = lower(COALESCE(base_uom, '')) THEN
        RETURN qty;
    END IF;

    SELECT (value #>> '{}')::numeric INTO factor
    FROM jsonb_each(COALESCE(conversions, '{}'::jsonb))
    WHERE lower(key) = lower(from_uom)
    LIMIT 1;

    IF factor IS NULL OR factor <= 0 THEN
        RETURN NULL;
    END IF;
    RETURN qty * factor;
EXCEPTION WHEN OTHERS THEN
    -- A conversions blob holding something non-numeric must not take down a
    -- report; an unusable factor is the same answer as a missing one.
    RETURN NULL;
END;
$$;

COMMENT ON FUNCTION to_item_unit(NUMERIC, TEXT, TEXT, JSONB) IS
    'Converts a po_lines.base_qty from its purchase_uom into the item base_uom. '
    'NULL when the item carries no usable conversion — never guesses a factor.';
