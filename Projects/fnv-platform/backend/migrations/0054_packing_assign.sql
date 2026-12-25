-- Supervisor-driven manual packing assignment.
--
-- Packing used to deal work out automatically: `generate` bound each work order
-- to a packer by the channel rota, weight-balanced. The client's supervisors
-- want to hand the work out themselves — by CATEGORY, not channel. A supervisor
-- is responsible for some categories (Fruit, Vegetable, …), sees only the items
-- to pack in those categories, and assigns them to packers by hand.
--
-- Two new facts the table shapes below encode:
--
--   * supervisor_categories — which categories a supervisor may see and assign.
--     Category is the free-text items.category value, the same vocabulary the
--     Items screen already uses; there is no categories table to reference.
--
--   * work_order_lines.assigned_packer_id — the packer an individual item was
--     handed to. NULL means "still in the pool, not handed to anyone". This is
--     the item-level grain the supervisor selects on.
--
-- The exclusivity grain stays the WORK ORDER: work_orders.assigned_user_id is
-- the packer the order is bound to. It becomes NULLABLE — a freshly generated
-- order is an unbound pool — and is set to a packer the first time any of its
-- items is assigned. Once set, the assign endpoint refuses to hand that order's
-- other items to a different packer, so one work order is never split across two
-- packers even though items are assigned a few at a time.

-- Which item categories a supervisor is responsible for.
CREATE TABLE supervisor_categories (
    tenant_id  UUID NOT NULL REFERENCES tenants(id),
    user_id    UUID NOT NULL,
    category   TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_by UUID,
    PRIMARY KEY (tenant_id, user_id, category),
    FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE CASCADE
);

ALTER TABLE supervisor_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE supervisor_categories FORCE ROW LEVEL SECURITY;
CREATE POLICY supervisor_categories_tenant_isolation ON supervisor_categories
    USING (tenant_id = current_tenant() OR is_platform_op())
    WITH CHECK (tenant_id = current_tenant() OR is_platform_op());

-- A generated work order now starts unbound; a packer is set on first assignment.
ALTER TABLE work_orders ALTER COLUMN assigned_user_id DROP NOT NULL;

-- A generated (pool) work order is one STORE's demand for the day — the grain a
-- supervisor hands out and the grain that cannot be split across two packers.
-- NULL for a hand-built work order, which may still span stores as before.
ALTER TABLE work_orders ADD COLUMN store_id UUID;
ALTER TABLE work_orders
    ADD CONSTRAINT work_orders_store_fk
    FOREIGN KEY (tenant_id, store_id) REFERENCES stores (tenant_id, id);

-- One pool order per store per day, so re-running Generate tops the same order
-- up instead of making a second one the supervisor would have to reconcile.
CREATE UNIQUE INDEX work_orders_store_day
    ON work_orders (tenant_id, fulfilment_date, store_id)
    WHERE store_id IS NOT NULL;

-- The item-level packer assignment the supervisor makes. NULL = still in the pool.
ALTER TABLE work_order_lines ADD COLUMN assigned_packer_id UUID;
ALTER TABLE work_order_lines
    ADD CONSTRAINT work_order_lines_assigned_packer_fk
    FOREIGN KEY (tenant_id, assigned_packer_id) REFERENCES users (tenant_id, id);

-- A packer's own screen asks "which lines are mine?" — index that lookup.
CREATE INDEX work_order_lines_assigned_packer ON work_order_lines (tenant_id, assigned_packer_id);

COMMENT ON COLUMN work_order_lines.assigned_packer_id IS
    'Packer this item was handed to by a supervisor. NULL = unassigned pool.';
