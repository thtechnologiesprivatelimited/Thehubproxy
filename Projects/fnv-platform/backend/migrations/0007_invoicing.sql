-- B5 part 2: invoicing (M14) and day close (FR-RTV-12).

CREATE TABLE invoices (
    tenant_id       UUID NOT NULL REFERENCES tenants(id),
    id              UUID NOT NULL,
    channel_id      UUID NOT NULL,
    store_id        UUID NOT NULL,
    po_id           UUID NOT NULL,
    fulfilment_date DATE NOT NULL,
    series_key      TEXT NOT NULL,
    number          BIGINT,
    formatted_number TEXT,
    status          TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'issued', 'corrected')),
    totals          JSONB NOT NULL DEFAULT '{}',
    -- Settlement reconciliation placeholder (Q-12): Phase 2 adds no breaking
    -- migration.
    settlement      JSONB,
    corrected_of_id UUID,
    issued_at       TIMESTAMPTZ,
    created_by      UUID,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, channel_id) REFERENCES channels (tenant_id, id),
    FOREIGN KEY (tenant_id, store_id) REFERENCES stores (tenant_id, id),
    FOREIGN KEY (tenant_id, po_id) REFERENCES pos (tenant_id, id)
);
CREATE INDEX invoices_date ON invoices (tenant_id, fulfilment_date);
CREATE UNIQUE INDEX invoices_number ON invoices (tenant_id, series_key, number) WHERE number IS NOT NULL;

CREATE TABLE invoice_lines (
    tenant_id  UUID NOT NULL,
    id         UUID NOT NULL,
    invoice_id UUID NOT NULL,
    item_id    UUID NOT NULL,
    grade      TEXT NOT NULL CHECK (grade IN ('A', 'B')),
    -- The verifiable breakdown shown on the invoice screen (FR-INV-01).
    dispatched_qty  NUMERIC(14,3) NOT NULL,
    not_sent_qty    NUMERIC(14,3) NOT NULL DEFAULT 0,
    gate_rejected_qty NUMERIC(14,3) NOT NULL DEFAULT 0,
    damaged_qty     NUMERIC(14,3) NOT NULL DEFAULT 0,
    billable_qty    NUMERIC(14,3) NOT NULL,
    overridden      BOOLEAN NOT NULL DEFAULT FALSE,
    rate            NUMERIC(12,2) NOT NULL,
    amount          NUMERIC(14,2) NOT NULL,
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices (tenant_id, id) ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, item_id) REFERENCES items (tenant_id, id)
);

CREATE TABLE day_closes (
    tenant_id       UUID NOT NULL REFERENCES tenants(id),
    fulfilment_date DATE NOT NULL,
    closed_by       UUID,
    closed_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    reopened_by     UUID,
    reopened_at     TIMESTAMPTZ,
    PRIMARY KEY (tenant_id, fulfilment_date)
);

DO $$
DECLARE t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY['invoices', 'invoice_lines', 'day_closes'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format(
            'CREATE POLICY %I_tenant_isolation ON %I USING (tenant_id = current_tenant() OR is_platform_op()) WITH CHECK (tenant_id = current_tenant() OR is_platform_op())',
            t, t);
    END LOOP;
END $$;

DO $$ BEGIN
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'fnv_app_test') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO fnv_app_test;
    END IF;
END $$;
