-- B1 masters: channels and stores (M2 CHN), items with aliases and channel
-- links (M1 ITM), vendors with payments and adjustments (M3 VND). Khata
-- movements post through the kernel ledger engine (kind vendor_khata); the
-- tables here are the domain records that reference those postings.

CREATE TABLE channels (
    tenant_id   UUID NOT NULL REFERENCES tenants(id),
    id          UUID NOT NULL,
    name        TEXT NOT NULL,
    code        TEXT NOT NULL,
    id_scheme   TEXT NOT NULL CHECK (id_scheme IN ('ean', 'own')),
    adapter_key TEXT NOT NULL DEFAULT 'generic_xlsx',
    active_import_format_version INT,
    status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    UNIQUE (tenant_id, code)
);

-- Versioned import-format history (FR-CHN-05): exactly one active version at
-- a time (the pointer on channels), all past versions preserved.
CREATE TABLE channel_format_versions (
    tenant_id   UUID NOT NULL,
    id          UUID NOT NULL,
    channel_id  UUID NOT NULL,
    version     INT NOT NULL,
    config      JSONB NOT NULL,
    created_by  UUID,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    UNIQUE (tenant_id, channel_id, version),
    FOREIGN KEY (tenant_id, channel_id) REFERENCES channels (tenant_id, id)
);

CREATE TABLE stores (
    tenant_id    UUID NOT NULL,
    id           UUID NOT NULL,
    channel_id   UUID NOT NULL,
    store_code   TEXT NOT NULL,
    name         TEXT NOT NULL DEFAULT '',
    city         TEXT NOT NULL DEFAULT '',
    address      TEXT NOT NULL DEFAULT '',
    auto_created BOOLEAN NOT NULL DEFAULT FALSE,
    status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    UNIQUE (tenant_id, channel_id, store_code),
    FOREIGN KEY (tenant_id, channel_id) REFERENCES channels (tenant_id, id)
);

CREATE TABLE items (
    tenant_id    UUID NOT NULL REFERENCES tenants(id),
    id           UUID NOT NULL,
    product_code TEXT NOT NULL,
    name_en      TEXT NOT NULL,
    name_hi      TEXT NOT NULL DEFAULT '',
    category     TEXT NOT NULL DEFAULT 'Vegetable',
    base_uom     TEXT NOT NULL DEFAULT 'kg',
    uom_conversions JSONB NOT NULL DEFAULT '{}',           -- e.g. {"crate": 20, "pack": 0.5}
    buffer_pct   NUMERIC(6,3) NOT NULL DEFAULT 0,          -- FR-ITM-05 default 0
    wastage_pct_override NUMERIC(6,3),                     -- FR-ITM-06 manual override
    wastage_pct_learned  NUMERIC(6,3),                     -- FR-GRD-06 writes this
    crate_kg     NUMERIC(10,3),                            -- FR-ITM-04
    catch_weight BOOLEAN NOT NULL DEFAULT FALSE,           -- FR-ITM-15
    nominal_pack_weight  NUMERIC(10,3),
    weight_variance_pct  NUMERIC(6,3),
    rate_band_min NUMERIC(12,2),                           -- FR-ITM-16
    rate_band_max NUMERIC(12,2),
    max_entry_qty NUMERIC(14,3),
    status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    UNIQUE (tenant_id, product_code)
);

-- Distinct searchable alias records (FR-ITM-02, A-02). An alias resolves to
-- exactly one item per tenant.
CREATE TABLE item_aliases (
    tenant_id UUID NOT NULL,
    id        UUID NOT NULL,
    item_id   UUID NOT NULL,
    alias     TEXT NOT NULL,
    PRIMARY KEY (tenant_id, id),
    UNIQUE (tenant_id, alias),
    FOREIGN KEY (tenant_id, item_id) REFERENCES items (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX item_aliases_item ON item_aliases (tenant_id, item_id);

-- The unique constraint IS the FR-ITM-08 rule: one channel code maps to one
-- item per channel; the API translates violations into "conflicts with item X".
CREATE TABLE item_channel_links (
    tenant_id    UUID NOT NULL,
    id           UUID NOT NULL,
    item_id      UUID NOT NULL,
    channel_id   UUID NOT NULL,
    channel_code TEXT NOT NULL,
    channel_name TEXT NOT NULL DEFAULT '',
    channel_price NUMERIC(12,2),
    quality_spec TEXT NOT NULL DEFAULT '',
    status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    UNIQUE (tenant_id, channel_id, channel_code),
    FOREIGN KEY (tenant_id, item_id) REFERENCES items (tenant_id, id) ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, channel_id) REFERENCES channels (tenant_id, id)
);
CREATE INDEX item_channel_links_item ON item_channel_links (tenant_id, item_id);

CREATE TABLE vendors (
    tenant_id UUID NOT NULL REFERENCES tenants(id),
    id        UUID NOT NULL,
    name      TEXT NOT NULL,
    type      TEXT NOT NULL CHECK (type IN ('mandi', 'farm')),
    phone     TEXT NOT NULL DEFAULT '',
    address   TEXT NOT NULL DEFAULT '',
    gstin     TEXT,
    opening_balance NUMERIC(14,2) NOT NULL DEFAULT 0,
    status    TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id)
);
-- Duplicate detection basis (FR-VND-02): same name + phone is one vendor.
CREATE UNIQUE INDEX vendors_name_phone ON vendors (tenant_id, lower(name), phone);

-- Payments (FR-VND-06). purchase_id is filled by the B3 pay-at-purchase flow;
-- NULL means an Admin standalone payment. Every row posts a vendor_khata
-- ledger entry in the same transaction (ref_type 'vendor_payment').
CREATE TABLE vendor_payments (
    tenant_id   UUID NOT NULL,
    id          UUID NOT NULL,
    vendor_id   UUID NOT NULL,
    purchase_id UUID,
    amount      NUMERIC(14,2) NOT NULL CHECK (amount > 0),
    mode        TEXT NOT NULL CHECK (mode IN ('cash', 'upi', 'bank')),
    reference   TEXT NOT NULL DEFAULT '',
    note        TEXT NOT NULL DEFAULT '',
    recorded_by UUID,
    ts          TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, vendor_id) REFERENCES vendors (tenant_id, id)
);
CREATE INDEX vendor_payments_vendor ON vendor_payments (tenant_id, vendor_id, ts);

-- Adjustments with a mandatory reason (FR-VND-07), posting ledger entries
-- (ref_type 'khata_adjustment').
CREATE TABLE khata_adjustments (
    tenant_id   UUID NOT NULL,
    id          UUID NOT NULL,
    vendor_id   UUID NOT NULL,
    direction   TEXT NOT NULL CHECK (direction IN ('credit', 'debit')),
    amount      NUMERIC(14,2) NOT NULL CHECK (amount > 0),
    reason      TEXT NOT NULL CHECK (length(trim(reason)) > 0),
    recorded_by UUID,
    ts          TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, vendor_id) REFERENCES vendors (tenant_id, id)
);
CREATE INDEX khata_adjustments_vendor ON khata_adjustments (tenant_id, vendor_id, ts);

-- RLS for every table in this migration, same policy as the kernel.
DO $$
DECLARE t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'channels', 'channel_format_versions', 'stores', 'items', 'item_aliases',
        'item_channel_links', 'vendors', 'vendor_payments', 'khata_adjustments'
    ] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format(
            'CREATE POLICY %I_tenant_isolation ON %I USING (tenant_id = current_tenant() OR is_platform_op()) WITH CHECK (tenant_id = current_tenant() OR is_platform_op())',
            t, t);
    END LOOP;
END $$;
