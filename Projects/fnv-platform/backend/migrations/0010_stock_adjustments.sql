-- B6/UAT M6: the two write paths that nudge on-hand stock outside the
-- receive→grade→pack→dispatch lifecycle — the Admin manual adjustment
-- (FR-STK-06) and the physical stock count (FR-STK-12). Both post a
-- compensating stock_item ledger delta; this table is the durable record of
-- WHY (reason is mandatory on both) and, for counts, the system-versus-counted
-- figures the M15 count-variance report and the "not counted in N days"
-- purchase-list warning read.

CREATE TABLE stock_adjustments (
    tenant_id   UUID NOT NULL REFERENCES tenants(id),
    id          UUID NOT NULL,
    item_id     UUID NOT NULL,
    grade       TEXT NOT NULL CHECK (grade IN ('A', 'B', 'U')), -- physical, loose buckets; packed (P) is reserved, never hand-counted
    source      TEXT NOT NULL CHECK (source IN ('manual', 'count')),
    system_qty  NUMERIC(14,3) NOT NULL,           -- ledger balance immediately before the post
    counted_qty NUMERIC(14,3),                    -- physical count, source = 'count' only
    delta       NUMERIC(14,3) NOT NULL,           -- signed stock_item delta actually posted (counted − system, or the manual nudge)
    reason      TEXT NOT NULL,
    created_by  UUID,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, item_id) REFERENCES items (tenant_id, id)
);
-- Per-item history + last-count lookup (freshness warning).
CREATE INDEX stock_adjustments_item ON stock_adjustments (tenant_id, item_id, created_at);
-- Count-variance report: filter by source over a date window.
CREATE INDEX stock_adjustments_count ON stock_adjustments (tenant_id, source, created_at);

ALTER TABLE stock_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_adjustments FORCE ROW LEVEL SECURITY;
CREATE POLICY stock_adjustments_tenant_isolation ON stock_adjustments
    USING (tenant_id = current_tenant() OR is_platform_op())
    WITH CHECK (tenant_id = current_tenant() OR is_platform_op());

DO $$ BEGIN
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'fnv_app_test') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON stock_adjustments TO fnv_app_test;
    END IF;
END $$;
