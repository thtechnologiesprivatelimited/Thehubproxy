-- ADR 0007 stage 5. An item ordered only ever as a count is bought as a count.
--
-- Every item in this estate was created in kilograms, because the importer's
-- auto-create hardcoded 'kg' (removed in stage 2). For produce the marketplaces
-- only ever order by the piece — coconuts, lemons, tender coconut, corn — that
-- forced somebody to type a weight per piece so the row could be converted. The
-- buyer then saw "16.8 kg of coconut" on a list he fills by counting coconuts,
-- and every one of those weights is a guess that silently scales every future
-- order.
--
-- Convert them: base UOM becomes 'piece', and each conversion stops meaning
-- "kilograms per pack" and starts meaning "pieces per pack" — a number the
-- marketplace already states in its own UOM string ("3unit" is three).
--
-- Deliberately conservative. An item qualifies only when EVERY one of its PO
-- lines names a count AND none of them names a weight. An item ordered both
-- ways is a two-unit product and belongs in stage 6, not here; converting it
-- would silently reinterpret its kilogram rows as piece counts.
--
-- Safe to recompute base_qty in place: verified before writing that the
-- qualifying items have no purchases, no stock ledger balance and no work order
-- lines, so nothing downstream is denominated in the old unit. Their 82
-- purchase-plan lines carry no operator adjustment, so regenerating them loses
-- no human decision.

CREATE TEMP TABLE piece_items ON COMMIT DROP AS
WITH parsed AS (
    SELECT pl.tenant_id, pl.item_id,
           pl.uom ~* '[0-9]\s*(g|gm|gms|gram|grams|kg|kgs)' AS names_a_weight,
           (regexp_match(pl.uom, '([0-9]+(?:\.[0-9]+)?)\s*(?:units|unit|pieces|piece|pcs|pc|nos)'))[1]
               AS names_a_count
    FROM po_lines pl
)
SELECT p.tenant_id, p.item_id
FROM parsed p
JOIN items i ON i.tenant_id = p.tenant_id AND i.id = p.item_id
WHERE i.status = 'active' AND i.base_uom = 'kg'
GROUP BY p.tenant_id, p.item_id
HAVING bool_and(p.names_a_count IS NOT NULL) AND NOT bool_or(p.names_a_weight);

-- 1. The conversions stop being weights and become counts.
UPDATE items i
SET base_uom = 'piece',
    uom_conversions = COALESCE((
        SELECT jsonb_object_agg(
                   e.key,
                   (regexp_match(e.key, '([0-9]+(?:\.[0-9]+)?)\s*(?:units|unit|pieces|piece|pcs|pc|nos)'))[1]::numeric)
        FROM jsonb_each(i.uom_conversions) e
        -- A key that names no count cannot be expressed in pieces; dropping it
        -- makes the next such row quarantine, which is the honest outcome.
        WHERE e.key ~ '([0-9]+(?:\.[0-9]+)?)\s*(units|unit|pieces|piece|pcs|pc|nos)'
    ), '{}'::jsonb),
    -- crate_kg is kilograms per crate and means nothing on a piece item.
    crate_kg = NULL,
    updated_at = now()
FROM piece_items pi
WHERE i.tenant_id = pi.tenant_id AND i.id = pi.item_id;

-- 2. Restate the demand those items already carry, in pieces.
UPDATE po_lines pl
SET base_qty = pl.ordered_qty *
    (regexp_match(pl.uom, '([0-9]+(?:\.[0-9]+)?)\s*(?:units|unit|pieces|piece|pcs|pc|nos)'))[1]::numeric
FROM piece_items pi
WHERE pl.tenant_id = pi.tenant_id AND pl.item_id = pi.item_id
  AND pl.uom ~ '([0-9]+(?:\.[0-9]+)?)\s*(units|unit|pieces|piece|pcs|pc|nos)';

-- 3. Drop the stale plan lines. They are derived from po_lines and regenerate
--    on the next import, quarantine resolution or manual generate; none of them
--    carries an operator adjustment worth preserving.
DELETE FROM purchase_plan_lines ppl
USING piece_items pi
WHERE ppl.tenant_id = pi.tenant_id AND ppl.item_id = pi.item_id;
