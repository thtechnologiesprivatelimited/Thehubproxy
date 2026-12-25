-- B4: work orders, packing, labels, segregation (M9/M10/M11).
-- Grade discipline (FR-GRD-09): every work-order line carries exactly one
-- grade from allotment through packing, segregation, and later dispatch.

CREATE TABLE work_orders (
    tenant_id        UUID NOT NULL REFERENCES tenants(id),
    id               UUID NOT NULL,
    fulfilment_date  DATE NOT NULL,
    assigned_user_id UUID NOT NULL,
    status           TEXT NOT NULL DEFAULT 'assigned' CHECK (status IN ('assigned', 'in_progress', 'done', 'cancelled')),
    reassigned_from_id UUID,
    created_by       UUID,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, assigned_user_id) REFERENCES users (tenant_id, id)
);
CREATE INDEX work_orders_day ON work_orders (tenant_id, fulfilment_date, assigned_user_id);

CREATE TABLE work_order_lines (
    tenant_id     UUID NOT NULL,
    id            UUID NOT NULL,
    work_order_id UUID NOT NULL,
    item_id       UUID NOT NULL,
    grade         TEXT NOT NULL CHECK (grade IN ('A', 'B')),
    target_qty    NUMERIC(14,3) NOT NULL CHECK (target_qty > 0),
    pack_count    INT,
    channel_id    UUID,
    store_id      UUID,
    status        TEXT NOT NULL DEFAULT 'assigned' CHECK (status IN ('assigned', 'in_progress', 'packed', 'labeled', 'segregated', 'cancelled')),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, work_order_id) REFERENCES work_orders (tenant_id, id) ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, item_id) REFERENCES items (tenant_id, id),
    FOREIGN KEY (tenant_id, store_id) REFERENCES stores (tenant_id, id)
);
CREATE INDEX work_order_lines_wo ON work_order_lines (tenant_id, work_order_id);
CREATE INDEX work_order_lines_item ON work_order_lines (tenant_id, item_id, grade, status);

CREATE TABLE packing_records (
    tenant_id          UUID NOT NULL REFERENCES tenants(id),
    id                 UUID NOT NULL,
    work_order_line_id UUID NOT NULL,
    input_qty          NUMERIC(14,3) NOT NULL,
    good_qty           NUMERIC(14,3) NOT NULL,
    packs_produced     INT NOT NULL DEFAULT 0,
    wastage_qty        NUMERIC(14,3) NOT NULL DEFAULT 0,
    shortage_qty       NUMERIC(14,3) NOT NULL DEFAULT 0,
    reason_code        TEXT NOT NULL DEFAULT '',
    packer_id          UUID,
    ts                 TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, work_order_line_id) REFERENCES work_order_lines (tenant_id, id)
);
CREATE INDEX packing_records_line ON packing_records (tenant_id, work_order_line_id);
CREATE INDEX packing_records_day ON packing_records (tenant_id, ts);

-- Label templates: versioned per channel (FR-CHN-05, FR-BAR-03).
CREATE TABLE label_templates (
    tenant_id  UUID NOT NULL,
    id         UUID NOT NULL,
    channel_id UUID NOT NULL,
    version    INT NOT NULL,
    config     JSONB NOT NULL,
    active     BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    UNIQUE (tenant_id, channel_id, version),
    FOREIGN KEY (tenant_id, channel_id) REFERENCES channels (tenant_id, id)
);

CREATE TABLE print_jobs (
    tenant_id          UUID NOT NULL,
    id                 UUID NOT NULL,
    work_order_line_id UUID NOT NULL,
    template_version   INT NOT NULL DEFAULT 0,
    count              INT NOT NULL,
    status             TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'printed', 'failed')),
    reprint_of_id      UUID,
    user_id            UUID,
    ts                 TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, work_order_line_id) REFERENCES work_order_lines (tenant_id, id)
);
CREATE INDEX print_jobs_line ON print_jobs (tenant_id, work_order_line_id);

-- Segregation lines materialize when packing completes; confirm/adjust with
-- reconciliation against the store's PO (FR-SEG-03/05).
CREATE TABLE segregation_lines (
    tenant_id          UUID NOT NULL REFERENCES tenants(id),
    id                 UUID NOT NULL,
    fulfilment_date    DATE NOT NULL,
    store_id           UUID NOT NULL,
    item_id            UUID NOT NULL,
    grade              TEXT NOT NULL CHECK (grade IN ('A', 'B')),
    work_order_line_id UUID NOT NULL,
    packed_qty         NUMERIC(14,3) NOT NULL,
    confirmed_qty      NUMERIC(14,3),
    status             TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed')),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, store_id) REFERENCES stores (tenant_id, id),
    FOREIGN KEY (tenant_id, item_id) REFERENCES items (tenant_id, id)
);
CREATE INDEX segregation_day ON segregation_lines (tenant_id, fulfilment_date, store_id);

-- Store segregation completion per date (FR-SEG-06), with override audit.
CREATE TABLE segregation_completions (
    tenant_id       UUID NOT NULL,
    fulfilment_date DATE NOT NULL,
    store_id        UUID NOT NULL,
    override_reason TEXT,
    completed_by    UUID,
    completed_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, fulfilment_date, store_id)
);

DO $$
DECLARE t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'work_orders', 'work_order_lines', 'packing_records', 'label_templates',
        'print_jobs', 'segregation_lines', 'segregation_completions'
    ] LOOP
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
