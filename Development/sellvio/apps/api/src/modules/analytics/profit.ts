import { sql } from "drizzle-orm";
import type { Database } from "@repo/db";

/**
 * Profit for a period.
 *
 * Deliberate choices, because a profit number that quietly means something
 * other than what the reader assumes is worse than no number at all:
 *
 *  - Basis is **delivered** orders, dated by delivery. An order that shipped
 *    but came back never earned anything, and counting it as revenue would
 *    flatter every month with a bad RTO rate.
 *  - COGS uses the cost captured on the order item. Items with no known cost
 *    are counted and reported separately, never treated as costing zero.
 *  - Net is net of **marketplace and shipping costs only**. Ad spend, staff,
 *    packaging and rent are not here and are labelled as excluded.
 */

export type ProfitReport = {
  from: string;
  to: string;
  revenue: number;
  cogs: number;
  grossProfit: number;
  grossMargin: number;
  fees: number;
  feesByKind: Array<{ kind: string; amount: number }>;
  netProfit: number;
  netMargin: number;
  orders: number;
  /** Revenue whose cost is known, as a share of total. Below 100 the numbers are partial. */
  costCoverage: number;
  itemsMissingCost: number;
  /** COGS of stock that came back in this period — a loss, not a cost of sale. */
  returnedCogs: number;
  returnedOrders: number;
};

const num = (v: unknown) => Number(v ?? 0);
const round2 = (n: number) => Math.round(n * 100) / 100;

export async function profitReport(
  db: Database,
  tenantId: string,
  from: Date,
  to: Date
): Promise<ProfitReport> {
  const base = await db.execute(sql`
    SELECT
      count(*)::int                          AS orders,
      coalesce(sum(o.total_amount), 0)       AS revenue
    FROM orders o
    WHERE o.tenant_id = ${tenantId}
      AND o.status = 'delivered'
      AND o.delivered_at BETWEEN ${from} AND ${to}
  `);

  const cogsRow = await db.execute(sql`
    SELECT
      coalesce(sum(oi.unit_cost * oi.quantity), 0)                AS cogs,
      count(*) FILTER (WHERE oi.unit_cost IS NULL)::int           AS missing,
      coalesce(sum(oi.total_price) FILTER (WHERE oi.unit_cost IS NOT NULL), 0) AS priced_revenue,
      coalesce(sum(oi.total_price), 0)                            AS item_revenue
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id
    WHERE o.tenant_id = ${tenantId}
      AND o.status = 'delivered'
      AND o.delivered_at BETWEEN ${from} AND ${to}
  `);

  const feeRows = await db.execute(sql`
    SELECT li.kind, coalesce(sum(-li.amount), 0) AS amount
    FROM payment_line_items li
    JOIN orders o ON o.id = li.order_id
    WHERE li.tenant_id = ${tenantId}
      AND o.status = 'delivered'
      AND o.delivered_at BETWEEN ${from} AND ${to}
      AND li.amount < 0
    GROUP BY li.kind
    ORDER BY 2 DESC
  `);

  const returned = await db.execute(sql`
    SELECT
      coalesce(sum(oi.unit_cost * oi.quantity), 0) AS cogs,
      count(DISTINCT o.id)::int                    AS orders
    FROM orders o
    JOIN order_items oi ON oi.order_id = o.id
    WHERE o.tenant_id = ${tenantId}
      AND o.status IN ('returned', 'rto')
      AND o.updated_at BETWEEN ${from} AND ${to}
  `);

  const b = (base.rows?.[0] ?? {}) as Record<string, unknown>;
  const c = (cogsRow.rows?.[0] ?? {}) as Record<string, unknown>;
  const r = (returned.rows?.[0] ?? {}) as Record<string, unknown>;

  const revenue = round2(num(b.revenue));
  const cogs = round2(num(c.cogs));
  const grossProfit = round2(revenue - cogs);

  const feesByKind = (feeRows.rows as Array<Record<string, unknown>>).map((row) => ({
    kind: String(row.kind),
    amount: round2(num(row.amount)),
  }));
  const fees = round2(feesByKind.reduce((t, f) => t + f.amount, 0));
  const netProfit = round2(grossProfit - fees);

  const itemRevenue = num(c.item_revenue);
  const pricedRevenue = num(c.priced_revenue);

  return {
    from: from.toISOString(),
    to: to.toISOString(),
    revenue,
    cogs,
    grossProfit,
    grossMargin: revenue > 0 ? round2((grossProfit / revenue) * 100) : 0,
    fees,
    feesByKind,
    netProfit,
    netMargin: revenue > 0 ? round2((netProfit / revenue) * 100) : 0,
    orders: Number(b.orders ?? 0),
    costCoverage: itemRevenue > 0 ? round2((pricedRevenue / itemRevenue) * 100) : 0,
    itemsMissingCost: Number(c.missing ?? 0),
    returnedCogs: round2(num(r.cogs)),
    returnedOrders: Number(r.orders ?? 0),
  };
}
