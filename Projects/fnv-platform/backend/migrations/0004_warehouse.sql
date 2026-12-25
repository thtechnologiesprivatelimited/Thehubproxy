-- B3: the mandi morning — stock-in with tare-based net computation, grading
-- with corrections, wastage records with media evidence, and the per-tenant
-- container tare configuration (FR-CRT-10).

CREATE TABLE asset_type_config (
    tenant_id      UUID NOT NULL REFERENCES tenants(id),
    asset_type     TEXT NOT NULL CHECK (asset_type IN ('crate', 'insulated_box')),
    tare_weight_kg NUMERIC(6,3) NOT NULL DEFAULT 0,
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, asset_type)
);

-- Media assets (wastage videos now; KYC docs, label PDFs later). Bytes live
-- in the storage backend (filesystem in dev, S3-compatible in prod); this
-- table is the authorization + metadata layer (FR-TEN-06, FR-NFR-10).
CREATE TABLE media_assets (
    tenant_id   UUID NOT NULL REFERENCES tenants(id),
    id          UUID NOT NULL,
    kind        TEXT NOT NULL CHECK (kind IN ('wastage_video', 'kyc', 'photo', 'label_pdf', 'invoice_pdf')),
    filename    TEXT NOT NULL,
    mime        TEXT NOT NULL,
    size_bytes  BIGINT NOT NULL,
    storage_key TEXT NOT NULL,
    created_by  UUID,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id)
);

-- Goods receipt (FR-STK-01/02/03). Draft rows post nothing; confirmation
-- posts the khata credit and the (ungraded) stock ledger movement atomically.
CREATE TABLE stock_ins (
    tenant_id        UUID NOT NULL REFERENCES tenants(id),
    id               UUID NOT NULL,
    fulfilment_date  DATE NOT NULL,
    vendor_id        UUID NOT NULL,
    purchase_line_id UUID,
    item_id          UUID NOT NULL,
    gross_qty        NUMERIC(14,3),
    crate_count      INT NOT NULL DEFAULT 0,
    qty              NUMERIC(14,3) NOT NULL,           -- net, base UOM
    uom              TEXT NOT NULL DEFAULT 'kg',
    rate             NUMERIC(12,2) NOT NULL,
    excess_qty       NUMERIC(14,3) NOT NULL DEFAULT 0, -- over indent requirement (FR-STK-02)
    crates_taken     INT NOT NULL DEFAULT 0,           -- only when no source purchase line
    status           TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'confirmed')),
    confirmed_at     TIMESTAMPTZ,
    created_by       UUID,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, vendor_id) REFERENCES vendors (tenant_id, id),
    FOREIGN KEY (tenant_id, item_id) REFERENCES items (tenant_id, id),
    FOREIGN KEY (tenant_id, purchase_line_id) REFERENCES purchase_lines (tenant_id, id)
);
CREATE INDEX stock_ins_date ON stock_ins (tenant_id, fulfilment_date, status);
CREATE INDEX stock_ins_item ON stock_ins (tenant_id, item_id);

-- Grading (FR-GRD-01..09). Corrections never mutate: the original flips to
-- corrected, a new record references it, and the ledger receives reversals.
CREATE TABLE grading_records (
    tenant_id       UUID NOT NULL REFERENCES tenants(id),
    id              UUID NOT NULL,
    stock_in_id     UUID NOT NULL,
    item_id         UUID NOT NULL,
    grade_a_qty     NUMERIC(14,3) NOT NULL DEFAULT 0,
    grade_b_qty     NUMERIC(14,3) NOT NULL DEFAULT 0,
    reject_qty      NUMERIC(14,3) NOT NULL DEFAULT 0,
    video_media_id  UUID,
    grader_id       UUID,
    corrected_of_id UUID,
    status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'corrected')),
    graded_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, stock_in_id) REFERENCES stock_ins (tenant_id, id),
    FOREIGN KEY (tenant_id, item_id) REFERENCES items (tenant_id, id),
    FOREIGN KEY (tenant_id, video_media_id) REFERENCES media_assets (tenant_id, id)
);
CREATE INDEX grading_records_stockin ON grading_records (tenant_id, stock_in_id);
CREATE INDEX grading_records_day ON grading_records (tenant_id, item_id, graded_at);

-- Wastage events across sources; feeds M15 analytics, and grading/packing
-- rows feed the learning job (FR-GRD-06, FR-RTV-09).
CREATE TABLE wastage_records (
    tenant_id  UUID NOT NULL REFERENCES tenants(id),
    id         UUID NOT NULL,
    source     TEXT NOT NULL CHECK (source IN ('grading', 'packing', 'rtv')),
    ref_id     UUID NOT NULL,
    item_id    UUID NOT NULL,
    qty        NUMERIC(14,3) NOT NULL,
    media_id   UUID,
    ts         TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, item_id) REFERENCES items (tenant_id, id)
);
CREATE INDEX wastage_records_item ON wastage_records (tenant_id, item_id, ts);

-- Plausibility deviations confirmed by the entering user (FR-PUR-13):
-- recorded on the line for Admin review.
ALTER TABLE purchase_lines ADD COLUMN deviation JSONB;

-- Items: track when learning last ran (FR-GRD-07 display).
ALTER TABLE items ADD COLUMN wastage_learned_at TIMESTAMPTZ;

DO $$
DECLARE t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'asset_type_config', 'media_assets', 'stock_ins', 'grading_records', 'wastage_records'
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
