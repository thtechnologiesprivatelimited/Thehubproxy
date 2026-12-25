-- Landed price per marketplace SKU (the Pricing screen).
--
-- Keyed on the CHANNEL LINK, not the item. Green Chilli is one item selling in
-- three pack sizes — Blinkit 100 g, Flipkart 75 g and 200 g — and the landed
-- price of each is genuinely different because the pack size multiplies the
-- material cost. One row per item would have to pick one of the three and be
-- wrong about the other two.
--
-- Only the MANUAL inputs live here. Base price and pack size are read live from
-- purchases and the channel link, so a price never goes stale against a rate
-- that has since moved. These figures are also deliberately isolated: nothing
-- else in the system reads them, so editing a margin here cannot disturb the
-- rate bands, the buy plan or an invoice.
CREATE TABLE IF NOT EXISTS pricing_inputs (
    tenant_id       UUID NOT NULL REFERENCES tenants(id),
    link_id         UUID NOT NULL,
    grading_pct     NUMERIC(6,3) NOT NULL DEFAULT 0,
    -- 10 means ₹10 when mode is 'inr', 10% when 'pct'. Two columns rather than
    -- a string like "10%": a number stays a number, and nobody has to wonder
    -- whether they remembered the percent sign.
    vendor_margin       NUMERIC(12,3) NOT NULL DEFAULT 0,
    vendor_margin_mode  TEXT NOT NULL DEFAULT 'pct'
                        CHECK (vendor_margin_mode IN ('pct', 'inr')),
    packaging_cost  NUMERIC(12,3) NOT NULL DEFAULT 0,
    labour_cost     NUMERIC(12,3) NOT NULL DEFAULT 0,
    transit_cost    NUMERIC(12,3) NOT NULL DEFAULT 0,
    updated_by      UUID REFERENCES users(id),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, link_id),
    FOREIGN KEY (tenant_id, link_id)
        REFERENCES item_channel_links(tenant_id, id) ON DELETE CASCADE
);

COMMENT ON TABLE pricing_inputs IS
    'Manual cost inputs for the landed-price screen, one row per marketplace SKU. '
    'Read by nothing else: these figures never feed rate bands, buying or invoicing.';

ALTER TABLE pricing_inputs ENABLE ROW LEVEL SECURITY;
ALTER TABLE pricing_inputs FORCE ROW LEVEL SECURITY;

CREATE POLICY pricing_inputs_tenant_isolation ON pricing_inputs
    USING (tenant_id = current_tenant() OR is_platform_op())
    WITH CHECK (tenant_id = current_tenant() OR is_platform_op());
