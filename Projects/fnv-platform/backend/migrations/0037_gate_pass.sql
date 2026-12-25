-- The Gate Pass: one act at goods-in, and a ticket when what arrives disagrees.
--
-- Receiving used to take three steps. Somebody keyed a stock-in draft against a
-- purchase line, somebody else counted it at the gate, and then it was
-- confirmed into stock. The middle document was the redundant one: the purchase
-- line already said what was coming, so the draft was a human re-typing a
-- prediction the system had already made.
--
-- So the draft goes. The gatekeeper works a list of purchase lines not yet
-- received, enters what actually turned up, and the receipt is written as a
-- CONSEQUENCE of that. Three steps become one.
--
-- This does not weaken the anti-skim rule request #6 was built for — it
-- sharpens it. The rule is that whoever recorded a delivery may not also verify
-- it. Before: buyer records purchase, someone keys a draft, someone else gates.
-- Now: buyer records the purchase, the GATEKEEPER verifies it. The separation
-- is between two people who were always going to be different, rather than
-- between a typist and a counter who might well be the same person.
--
-- Three decisions worth recording:
--
-- 1. GOOD STOCK ENTERS IMMEDIATELY. Received minus damaged goes into inventory
--    the moment it is counted, without waiting for an Admin. Produce is
--    physically on the floor and the packing plan needs to see it; holding it
--    behind a decision would stall the morning on somebody who is asleep. What
--    waits for the Admin is the MONEY, not the goods.
--
-- 2. A DISCREPANCY NEVER BLOCKS THE NEXT ITEM. The gatekeeper marks it and
--    carries on down the list. A gate that stops dead on the first short
--    delivery is a gate people stop using.
--
-- 3. THE GATE IS STILL RECORDED ONCE. The ticket and the Admin's decision sit
--    ON TOP of the count; they never reopen it. A re-enterable gate lets
--    somebody verify 90, see the flag, and re-verify 100 to clear it, which is
--    the exact hole the whole thing exists to close.

-- Several photos per record, where every media attachment so far has been a
-- single FK column (packing_records.media_id, receivings.proof_media_id,
-- stock_ins.gate_proof_media_id). A gatekeeper photographing a short pallet
-- takes three pictures, not one, and the same photos have to be readable from
-- the receipt AND from the ticket raised about it.
CREATE TABLE media_links (
    tenant_id   UUID NOT NULL REFERENCES tenants(id),
    id          UUID NOT NULL,
    media_id    UUID NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id   UUID NOT NULL,
    created_by  UUID,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, media_id) REFERENCES media_assets (tenant_id, id) ON DELETE CASCADE
);
-- Always read as "every photo of this thing".
CREATE INDEX media_links_entity ON media_links (tenant_id, entity_type, entity_id);
-- The same photo may hang off both a receipt and its ticket, but only once each.
CREATE UNIQUE INDEX media_links_unique ON media_links (tenant_id, entity_type, entity_id, media_id);

-- What actually arrived, when it disagrees with what was bought.
--
-- There is no general ticket system in this codebase and this deliberately does
-- not invent one. It follows the shape everything else here uses for a
-- discrepancy: a record against the source row, a mandatory human reason, an
-- Admin-only decision, and an audit entry — the same pattern as
-- stock_adjustments and the gate-mismatch report.
CREATE TABLE goods_in_tickets (
    tenant_id       UUID NOT NULL REFERENCES tenants(id),
    id              UUID NOT NULL,
    stock_in_id     UUID NOT NULL,
    item_id         UUID NOT NULL,
    vendor_id       UUID NOT NULL,
    fulfilment_date DATE NOT NULL,
    kind            TEXT NOT NULL CHECK (kind IN
                        ('shortage', 'excess', 'damaged', 'wrong_item', 'quality', 'other')),
    -- All three in the unit the purchase was made in, which is not always the
    -- item's own: an order counted in pieces is received in pieces.
    expected_qty    NUMERIC(14,3) NOT NULL,
    received_qty    NUMERIC(14,3) NOT NULL,
    damaged_qty     NUMERIC(14,3) NOT NULL DEFAULT 0,
    uom             TEXT NOT NULL,
    remarks         TEXT NOT NULL DEFAULT '',
    raised_by       UUID,
    raised_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    status          TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'decided')),
    -- What the Admin chose to do about it. NULL until they decide.
    decision        TEXT CHECK (decision IN
                        ('accept_received', 'accept_shortage', 'reject_delivery',
                         'return_goods', 'request_replacement')),
    decision_note   TEXT NOT NULL DEFAULT '',
    decided_by      UUID,
    decided_at      TIMESTAMPTZ,
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, stock_in_id) REFERENCES stock_ins (tenant_id, id) ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, item_id)     REFERENCES items     (tenant_id, id),
    FOREIGN KEY (tenant_id, vendor_id)   REFERENCES vendors   (tenant_id, id),
    -- A decision is all-or-nothing: who, when and what, together or not at all.
    CONSTRAINT goods_in_tickets_decision_complete CHECK (
        (status = 'open'    AND decision IS NULL AND decided_by IS NULL AND decided_at IS NULL) OR
        (status = 'decided' AND decision IS NOT NULL AND decided_at IS NOT NULL))
);
-- The Admin's queue: everything still waiting on a decision, oldest first.
CREATE INDEX goods_in_tickets_open ON goods_in_tickets (tenant_id, raised_at)
    WHERE status = 'open';
CREATE INDEX goods_in_tickets_stock_in ON goods_in_tickets (tenant_id, stock_in_id);

-- Of what arrived, how much was unusable. Received 90 of 100 ordered with 10 of
-- those rotten means 80 enters stock: packing must never be handed produce
-- somebody has already marked as rot.
ALTER TABLE stock_ins ADD COLUMN damaged_qty NUMERIC(14,3) NOT NULL DEFAULT 0
    CHECK (damaged_qty >= 0);

-- The unit the receipt is counted in. The column has existed since the first
-- warehouse migration and has never once been written — every row carries the
-- DEFAULT 'kg', which was true while everything was weighed and became a lie
-- the moment an item could be bought by the piece.
COMMENT ON COLUMN stock_ins.uom IS
    'The unit qty is counted in. Written from the purchase line''s unit, or the '
    'item''s own; before migration 0037 nothing set it and every row said kg.';

ALTER TABLE media_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE media_links FORCE ROW LEVEL SECURITY;
CREATE POLICY media_links_tenant ON media_links
    USING (tenant_id = current_tenant() OR is_platform_op())
    WITH CHECK (tenant_id = current_tenant() OR is_platform_op());

ALTER TABLE goods_in_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE goods_in_tickets FORCE ROW LEVEL SECURITY;
CREATE POLICY goods_in_tickets_tenant ON goods_in_tickets
    USING (tenant_id = current_tenant() OR is_platform_op())
    WITH CHECK (tenant_id = current_tenant() OR is_platform_op());

-- The Gatekeeper.
--
-- The job has been described in every conversation about goods-in and has never
-- existed in the system — the gate was done by whoever held Supervisor, which
-- makes "the gatekeeper may not be the buyer" a house rule rather than
-- something the software can hold to. Now it is a role.
--
-- Deliberately narrow: receive goods, see what was ordered and from whom, and
-- nothing else. It cannot grade, pack, dispatch, or decide its own tickets —
-- deciding is STK Full, which only the Admin holds.
--
-- Seeded for every existing tenant, because core roles are otherwise only
-- created when a tenant is provisioned (cmd/platformctl) and these tenants
-- already exist.
INSERT INTO roles (tenant_id, id, name, is_core, permissions)
SELECT t.id, gen_random_uuid(), 'Gatekeeper', TRUE,
       '{"STK":"write","ITM":"read","VND":"read","PUR":"read"}'::jsonb
FROM tenants t
ON CONFLICT (tenant_id, name) DO NOTHING;
