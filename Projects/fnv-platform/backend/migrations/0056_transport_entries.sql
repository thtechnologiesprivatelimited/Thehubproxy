-- Transport report: the dispatched quantity and shortage a supervisor records
-- by hand against what each store ordered for the day.
--
-- The rest of the platform derives dispatched quantities from the packing and
-- dispatch flow, but the transport report is filled in manually — the day's
-- indent gives the ordered figure, and the supervisor types what actually went
-- out and what fell short. One row per (store, item) per day; NULL means "not
-- entered yet", which reads as blank on the screen rather than zero.
CREATE TABLE transport_entries (
    tenant_id       UUID NOT NULL REFERENCES tenants(id),
    fulfilment_date DATE NOT NULL,
    store_id        UUID NOT NULL,
    item_id         UUID NOT NULL,
    dispatched      NUMERIC(14,3),
    shortage        NUMERIC(14,3),
    updated_by      UUID,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, fulfilment_date, store_id, item_id),
    FOREIGN KEY (tenant_id, store_id) REFERENCES stores (tenant_id, id),
    FOREIGN KEY (tenant_id, item_id) REFERENCES items (tenant_id, id)
);

ALTER TABLE transport_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE transport_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY transport_entries_tenant_isolation ON transport_entries
    USING (tenant_id = current_tenant() OR is_platform_op())
    WITH CHECK (tenant_id = current_tenant() OR is_platform_op());
