-- Three gaps from the aggregator-pattern audit.
-- Additive: one enum value, four nullable columns, one unique index.

-- 1. An order a channel has not yet confirmed. Resolves without seller action.
ALTER TYPE order_status ADD VALUE IF NOT EXISTS 'unverified';

-- 2. Who owns the shipping label. Channel-owned labels must not be re-booked.
ALTER TABLE orders     ADD COLUMN IF NOT EXISTS label_source text;
ALTER TABLE shipments  ADD COLUMN IF NOT EXISTS label_source text;

-- 3. How a channel's orders are accepted: auto | inventory | manual.
ALTER TABLE channels   ADD COLUMN IF NOT EXISTS accept_mode text;

-- 4. Marketplaces need two invoices per order, not one.
ALTER TABLE invoices   ADD COLUMN IF NOT EXISTS invoice_type text;
