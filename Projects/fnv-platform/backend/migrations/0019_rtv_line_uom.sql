-- FR-RTV-03: an RTV line records item, quantity AND uom. The column was never
-- created, so both capture paths hardcoded kg and a return of a count-packed
-- item ("6 units") could not be stated in the unit it was actually returned in.
--
-- Backfilled from the item's base UOM via the dispatch line, which is what the
-- hardcoded 'kg' was standing in for. Existing rows keep their real meaning.
ALTER TABLE rtv_lines ADD COLUMN uom TEXT NOT NULL DEFAULT '';

UPDATE rtv_lines rl
SET uom = i.base_uom
FROM dispatch_lines dl
JOIN items i ON i.tenant_id = dl.tenant_id AND i.id = dl.item_id
WHERE dl.tenant_id = rl.tenant_id
  AND dl.id = rl.dispatch_line_id
  AND rl.uom = '';
