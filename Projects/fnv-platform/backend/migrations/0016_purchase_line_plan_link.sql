-- FR-PUR-08: distinguish a planned purchase (the item was on the day's buying
-- list) from an unplanned one, and soft-link a planned line back to the plan
-- line it fulfils. No FK — purchase plans are regenerated freely, so the link
-- is advisory and must survive a plan regeneration.
ALTER TABLE purchase_lines ADD COLUMN IF NOT EXISTS plan_line_id UUID;
CREATE INDEX IF NOT EXISTS purchase_lines_plan ON purchase_lines (tenant_id, plan_line_id);
