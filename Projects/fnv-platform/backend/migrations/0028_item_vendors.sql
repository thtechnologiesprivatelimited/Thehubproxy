-- Developer request #4: at purchase, offer only the vendors who supply this
-- item, not the whole book.
--
-- The association already exists implicitly — a vendor who has sold you an item
-- supplies it — but only as history nobody queries at entry time, so the mandi
-- run picks from a list that grows with every vendor ever added and a
-- mis-selection is one keystroke away.
--
-- Made explicit so it can also be curated: a new vendor can be associated
-- before their first sale, and one who no longer carries an item can be
-- removed without rewriting history.
CREATE TABLE item_vendors (
    tenant_id  UUID NOT NULL REFERENCES tenants(id),
    item_id    UUID NOT NULL,
    vendor_id  UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, item_id, vendor_id),
    FOREIGN KEY (tenant_id, item_id) REFERENCES items (tenant_id, id) ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, vendor_id) REFERENCES vendors (tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX item_vendors_vendor ON item_vendors (tenant_id, vendor_id);

ALTER TABLE item_vendors ENABLE ROW LEVEL SECURITY;
ALTER TABLE item_vendors FORCE ROW LEVEL SECURITY;
CREATE POLICY item_vendors_tenant_isolation ON item_vendors
    USING (tenant_id = current_tenant() OR is_platform_op())
    WITH CHECK (tenant_id = current_tenant() OR is_platform_op());

-- Seed from what has actually been bought, so the filter is useful on day one
-- rather than empty until somebody curates it. Every past purchase is evidence
-- that vendor supplies that item.
INSERT INTO item_vendors (tenant_id, item_id, vendor_id)
SELECT DISTINCT pl.tenant_id, pl.item_id, p.vendor_id
FROM purchase_lines pl
JOIN purchases p ON p.tenant_id = pl.tenant_id AND p.id = pl.purchase_id
ON CONFLICT DO NOTHING;

COMMENT ON TABLE item_vendors IS
    'Which vendors supply which items (FR request #4). Seeded from purchase '
    'history; curated thereafter. An item with no rows falls back to showing '
    'every vendor, so the filter never hides the whole book.';
