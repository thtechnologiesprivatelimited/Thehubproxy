-- ADR 0007 stage 1. toBase() resolves a marketplace UOM by an exact lookup in
-- items.uom_conversions, so every spelling of the same pack needed its own
-- entry: "200 g", "200g" and "200 G" were three different conversions for one
-- 200 grams. A marketplace that changed its spacing quarantined rows for an
-- item that was already completely mapped.
--
-- Fold the stored keys to the canonical form the code now looks up with:
-- lowercase, no whitespace. Case and spacing only — dots and hyphens carry
-- meaning ("1.0Units(140-170g)", "400-450g") and folding them would collide
-- "1.0 units" with "10 units".
--
-- Measured before writing this: 12 spelling groups collapse across the estate,
-- and the only two items holding a collision within their own map
-- (Cauliflower Florets "200 g"/"200g", Raw Banana "3 Units"/"3 units") carry
-- identical values, so no conversion factor is lost. DISTINCT ON keeps the
-- lowest raw key of each group, which is arbitrary but only matters if a future
-- estate disagrees with itself; that case is a data error worth surfacing, not
-- silently averaging.
UPDATE items i
SET uom_conversions = folded.map
FROM (
    SELECT x.id,
           COALESCE(jsonb_object_agg(x.norm_key, x.value), '{}'::jsonb) AS map
    FROM (
        SELECT DISTINCT ON (it.id, lower(regexp_replace(e.key, '\s', '', 'g')))
               it.id,
               lower(regexp_replace(e.key, '\s', '', 'g')) AS norm_key,
               e.value
        FROM items it, LATERAL jsonb_each(it.uom_conversions) e
        ORDER BY it.id, lower(regexp_replace(e.key, '\s', '', 'g')), e.key
    ) x
    GROUP BY x.id
) folded
WHERE i.id = folded.id
  AND i.uom_conversions <> folded.map;

-- The same fold on the historical rows, so a re-parse or a report that joins
-- a stored po_lines.uom back to a conversion key still matches. base_qty was
-- computed at import and is untouched.
UPDATE po_lines SET uom = lower(regexp_replace(uom, '\s', '', 'g'))
WHERE uom <> lower(regexp_replace(uom, '\s', '', 'g'));

UPDATE quarantine_rows SET uom = lower(regexp_replace(uom, '\s', '', 'g'))
WHERE status = 'open'
  AND uom <> lower(regexp_replace(uom, '\s', '', 'g'));
