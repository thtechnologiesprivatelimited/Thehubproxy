-- Releasing the day's buying list to the phones.
--
-- FR-PUR-01 built the plan the moment an indent was imported, so nobody had to
-- open the admin panel and press "generate" before buying could start. The
-- intent was sound and the effect was not: the plan appeared on the buyers'
-- phones straight away, including on days where half the codes were still
-- sitting in quarantine. A buyer opening it early got a list that was quietly
-- short — real, plausible, and missing whatever had not been mapped yet — with
-- nothing on the screen to say so.
--
-- The client's report was "it is generating the purchase list on the phone even
-- though we have not clicked generate". The fix is not to stop building it: a
-- plan that only exists after somebody remembers to press a button is the
-- problem FR-PUR-01 was written to solve, and it puts the mandi run behind an
-- admin login. What was missing is the moment a person says "this list is
-- ready".
--
-- So the plan is still built automatically, and stays invisible to the phones
-- until it is RELEASED. The admin sees it the whole time, unmapped-code count
-- and all, which is precisely who should be looking at an incomplete list.
--
-- Two notes on the shape:
--
--   * A row per released day, not a flag on the lines. The lines are rebuilt
--     from scratch on every import and every mapping — GeneratePlanTx upserts
--     and deletes — so a flag stored on them would be wiped by the next
--     resolve, silently un-releasing a day somebody had already released.
--
--   * Withdrawing deletes the row rather than setting a flag. "Released" is a
--     fact about now, not a history; the audit log already records who released
--     and who withdrew, which is where that question belongs.

CREATE TABLE purchase_plan_releases (
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  fulfilment_date date NOT NULL,
  released_at     timestamptz NOT NULL DEFAULT now(),
  released_by     uuid REFERENCES users(id),
  PRIMARY KEY (tenant_id, fulfilment_date)
);

ALTER TABLE purchase_plan_releases ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_plan_releases FORCE ROW LEVEL SECURITY;
CREATE POLICY purchase_plan_releases_tenant ON purchase_plan_releases
  USING (tenant_id = current_tenant()) WITH CHECK (tenant_id = current_tenant());

-- Existing days are treated as released. Anything already imported was already
-- visible to the buyers before this migration, and hiding it retroactively
-- would empty the phone of a list somebody is halfway through buying against.
-- NULL::uuid, not a bare NULL: Postgres types an unadorned NULL in a SELECT
-- list as text and then refuses the insert.
INSERT INTO purchase_plan_releases (tenant_id, fulfilment_date, released_at, released_by)
SELECT DISTINCT tenant_id, fulfilment_date, now(), NULL::uuid
FROM purchase_plan_lines
ON CONFLICT DO NOTHING;
