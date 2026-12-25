-- B2: daily orders — indents and store-wise POs from marketplace imports
-- (M4 IND), quarantine for unmatched codes, purchase plan lines (M5 PUR).
-- The purchases tables ship now per the phase-boundary rule (SRS Section 14)
-- even though purchase-entry endpoints land in B3.

-- Original uploaded files, retained for audit (FR-IND-12). Interim storage in
-- the database; moves to object storage when the media kernel lands with B3
-- (videos need it anyway). Retention 1 year per FR-NFR-12.
CREATE TABLE import_files (
    tenant_id  UUID NOT NULL REFERENCES tenants(id),
    id         UUID NOT NULL,
    filename   TEXT NOT NULL,
    mime       TEXT NOT NULL DEFAULT 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    bytes      BYTEA NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id)
);

CREATE TABLE indents (
    tenant_id      UUID NOT NULL REFERENCES tenants(id),
    id             UUID NOT NULL,
    channel_id     UUID NOT NULL,
    fulfilment_date DATE NOT NULL,
    source         TEXT NOT NULL DEFAULT 'file' CHECK (source IN ('file', 'manual')),
    source_file_id UUID,
    status         TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'replaced', 'closed')),
    import_summary JSONB NOT NULL DEFAULT '{}',
    created_by     UUID,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, channel_id) REFERENCES channels (tenant_id, id),
    FOREIGN KEY (tenant_id, source_file_id) REFERENCES import_files (tenant_id, id)
);
CREATE INDEX indents_date ON indents (tenant_id, fulfilment_date, status);

CREATE TABLE pos (
    tenant_id UUID NOT NULL,
    id        UUID NOT NULL,
    indent_id UUID NOT NULL,
    store_id  UUID NOT NULL,
    po_number TEXT NOT NULL DEFAULT '',
    status    TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'voided')),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, indent_id) REFERENCES indents (tenant_id, id) ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, store_id) REFERENCES stores (tenant_id, id)
);
CREATE INDEX pos_indent ON pos (tenant_id, indent_id);

-- ordered_qty is as-in-file; base_qty is converted to the item's base UOM at
-- match time so the day requirement is a plain SUM (FR-IND-09, FR-ITM-03).
CREATE TABLE po_lines (
    tenant_id    UUID NOT NULL,
    id           UUID NOT NULL,
    po_id        UUID NOT NULL,
    item_id      UUID NOT NULL,
    channel_code TEXT NOT NULL,
    ordered_qty  NUMERIC(14,3) NOT NULL,
    uom          TEXT NOT NULL DEFAULT '',
    base_qty     NUMERIC(14,3) NOT NULL,
    rate         NUMERIC(12,2),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, po_id) REFERENCES pos (tenant_id, id) ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, item_id) REFERENCES items (tenant_id, id)
);
CREATE INDEX po_lines_po ON po_lines (tenant_id, po_id);
CREATE INDEX po_lines_item ON po_lines (tenant_id, item_id);

-- Unmatched rows wait here; the day requirement never includes them until
-- resolved (FR-IND-05/06).
CREATE TABLE quarantine_rows (
    tenant_id        UUID NOT NULL,
    id               UUID NOT NULL,
    indent_id        UUID NOT NULL,
    store_id         UUID NOT NULL,
    channel_code     TEXT NOT NULL,
    item_name        TEXT NOT NULL DEFAULT '',
    qty              NUMERIC(14,3) NOT NULL,
    uom              TEXT NOT NULL DEFAULT '',
    rate             NUMERIC(12,2),
    raw              JSONB NOT NULL DEFAULT '{}',
    status           TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
    resolved_item_id UUID,
    resolved_by      UUID,
    resolved_at      TIMESTAMPTZ,
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, indent_id) REFERENCES indents (tenant_id, id) ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, store_id) REFERENCES stores (tenant_id, id)
);
CREATE INDEX quarantine_open ON quarantine_rows (tenant_id, indent_id, status);

-- Purchase plan (M5): computed and adjusted kept side by side (FR-PUR-05),
-- inputs JSON shows the working (FR-PUR-04), changed_since_adjust flags lines
-- whose computed value moved after a manual adjustment (FR-PUR-06).
CREATE TABLE purchase_plan_lines (
    tenant_id       UUID NOT NULL REFERENCES tenants(id),
    id              UUID NOT NULL,
    fulfilment_date DATE NOT NULL,
    item_id         UUID NOT NULL,
    computed_qty    NUMERIC(14,3) NOT NULL,
    adjusted_qty    NUMERIC(14,3),
    inputs          JSONB NOT NULL DEFAULT '{}',
    changed_since_adjust BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    UNIQUE (tenant_id, fulfilment_date, item_id),
    FOREIGN KEY (tenant_id, item_id) REFERENCES items (tenant_id, id)
);

-- B3 tables shipped now so later milestones add no breaking migrations.
CREATE TABLE purchases (
    tenant_id        UUID NOT NULL REFERENCES tenants(id),
    id               UUID NOT NULL,
    vendor_id        UUID NOT NULL,
    fulfilment_date  DATE NOT NULL,
    purchase_datetime TIMESTAMPTZ NOT NULL DEFAULT now(),
    payment_status   TEXT NOT NULL DEFAULT 'credit' CHECK (payment_status IN ('credit', 'paid_partial', 'paid_full')),
    notes            TEXT NOT NULL DEFAULT '',
    status           TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'voided')),
    created_by       UUID,
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, vendor_id) REFERENCES vendors (tenant_id, id)
);
CREATE INDEX purchases_date ON purchases (tenant_id, fulfilment_date);

CREATE TABLE purchase_lines (
    tenant_id    UUID NOT NULL,
    id           UUID NOT NULL,
    purchase_id  UUID NOT NULL,
    item_id      UUID NOT NULL,
    qty          NUMERIC(14,3) NOT NULL,
    uom          TEXT NOT NULL DEFAULT 'kg',
    rate         NUMERIC(12,2) NOT NULL,
    rate_status  TEXT NOT NULL DEFAULT 'final' CHECK (rate_status IN ('provisional', 'final')),
    amount       NUMERIC(14,2) NOT NULL,
    crates_taken INT NOT NULL DEFAULT 0,
    planned      BOOLEAN NOT NULL DEFAULT TRUE,
    stock_in_id  UUID,
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, purchase_id) REFERENCES purchases (tenant_id, id) ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, item_id) REFERENCES items (tenant_id, id)
);

DO $$
DECLARE t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'import_files', 'indents', 'pos', 'po_lines', 'quarantine_rows',
        'purchase_plan_lines', 'purchases', 'purchase_lines'
    ] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format(
            'CREATE POLICY %I_tenant_isolation ON %I USING (tenant_id = current_tenant() OR is_platform_op()) WITH CHECK (tenant_id = current_tenant() OR is_platform_op())',
            t, t);
    END LOOP;
END $$;

-- The non-superuser app/test role needs access to the new tables.
DO $$ BEGIN
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'fnv_app_test') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO fnv_app_test;
    END IF;
END $$;
