-- B5 part 1: dispatch and returns (M12, M13). Invoicing and day-close land
-- with the next migration.

CREATE TABLE driver_profiles (
    tenant_id      UUID NOT NULL REFERENCES tenants(id),
    user_id        UUID NOT NULL,
    license_number TEXT NOT NULL,
    license_expiry DATE NOT NULL,
    kyc_media_ids  UUID[] NOT NULL DEFAULT '{}',
    address        TEXT NOT NULL DEFAULT '',
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, user_id),
    FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id)
);

CREATE TABLE dispatches (
    tenant_id       UUID NOT NULL REFERENCES tenants(id),
    id              UUID NOT NULL,
    fulfilment_date DATE NOT NULL,
    driver_user_id  UUID NOT NULL,
    vehicle_number  TEXT NOT NULL,
    gate            TEXT NOT NULL DEFAULT '',
    status          TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'confirmed')),
    confirmed_at    TIMESTAMPTZ,
    created_by      UUID,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, driver_user_id) REFERENCES users (tenant_id, id)
);
CREATE INDEX dispatches_day ON dispatches (tenant_id, fulfilment_date);
CREATE INDEX dispatches_driver ON dispatches (tenant_id, driver_user_id);

-- Grade carries from segregation (FR-GRD-09): one billing grade per line.
CREATE TABLE dispatch_lines (
    tenant_id           UUID NOT NULL,
    id                  UUID NOT NULL,
    dispatch_id         UUID NOT NULL,
    store_id            UUID NOT NULL,
    item_id             UUID NOT NULL,
    grade               TEXT NOT NULL CHECK (grade IN ('A', 'B')),
    qty                 NUMERIC(14,3) NOT NULL,
    segregation_line_id UUID,
    scans               JSONB NOT NULL DEFAULT '[]',
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, dispatch_id) REFERENCES dispatches (tenant_id, id) ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, store_id) REFERENCES stores (tenant_id, id),
    FOREIGN KEY (tenant_id, item_id) REFERENCES items (tenant_id, id)
);
CREATE INDEX dispatch_lines_dispatch ON dispatch_lines (tenant_id, dispatch_id);
CREATE INDEX dispatch_lines_store ON dispatch_lines (tenant_id, store_id, item_id);

CREATE TABLE receivings (
    tenant_id           UUID NOT NULL REFERENCES tenants(id),
    id                  UUID NOT NULL,
    dispatch_id         UUID NOT NULL,
    store_id            UUID NOT NULL,
    driver_user_id      UUID NOT NULL,
    acknowledgment_ref  TEXT NOT NULL DEFAULT '',
    received_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, dispatch_id) REFERENCES dispatches (tenant_id, id)
);

CREATE TABLE receiving_lines (
    tenant_id        UUID NOT NULL,
    id               UUID NOT NULL,
    receiving_id     UUID NOT NULL,
    dispatch_line_id UUID NOT NULL,
    accepted_qty     NUMERIC(14,3) NOT NULL,
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, receiving_id) REFERENCES receivings (tenant_id, id) ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, dispatch_line_id) REFERENCES dispatch_lines (tenant_id, id)
);

CREATE TABLE rtv_notes (
    tenant_id   UUID NOT NULL REFERENCES tenants(id),
    id          UUID NOT NULL,
    dispatch_id UUID NOT NULL,
    store_id    UUID NOT NULL,
    source      TEXT NOT NULL DEFAULT 'driver' CHECK (source IN ('driver', 'imported', 'manual')),
    created_by  UUID,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, dispatch_id) REFERENCES dispatches (tenant_id, id)
);

CREATE TABLE rtv_lines (
    tenant_id          UUID NOT NULL,
    id                 UUID NOT NULL,
    rtv_note_id        UUID NOT NULL,
    dispatch_line_id   UUID NOT NULL,
    type               TEXT NOT NULL CHECK (type IN ('not_sent', 'damaged', 'gate_rejected')),
    reason_code        TEXT NOT NULL DEFAULT '',
    qty                NUMERIC(14,3) NOT NULL CHECK (qty > 0),
    reinspect_good_qty NUMERIC(14,3),
    reinspect_waste_qty NUMERIC(14,3),
    loss_value         NUMERIC(14,2),
    media_id           UUID,
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, rtv_note_id) REFERENCES rtv_notes (tenant_id, id) ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, dispatch_line_id) REFERENCES dispatch_lines (tenant_id, id)
);
CREATE INDEX rtv_lines_dispatch_line ON rtv_lines (tenant_id, dispatch_line_id);

DO $$
DECLARE t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'driver_profiles', 'dispatches', 'dispatch_lines', 'receivings',
        'receiving_lines', 'rtv_notes', 'rtv_lines'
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
