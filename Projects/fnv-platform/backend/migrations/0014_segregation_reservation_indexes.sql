-- ADR 0005 — segregation confirmation reserves against packed stock.
--
-- reservedPacked(item) sums confirmed_qty over confirmed segregation lines that
-- have not yet been dispatched. These two indexes serve that query: the first
-- groups confirmed lines by item, the second is the anti-join that decides
-- "not yet dispatched" (a dispatch_line pointing at the segregation line).
CREATE INDEX IF NOT EXISTS segregation_item_status
    ON segregation_lines (tenant_id, item_id, status);

CREATE INDEX IF NOT EXISTS dispatch_lines_segregation
    ON dispatch_lines (tenant_id, segregation_line_id)
    WHERE segregation_line_id IS NOT NULL;
