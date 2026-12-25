import { and, eq, isNull, sql } from "drizzle-orm";
import { orderItems } from "@repo/db/schema";
import type { Database } from "@repo/db";

/**
 * Capture what each item cost, at the moment the order arrives.
 *
 * Matched on SKU against the seller's product catalogue. Items with no
 * matching product, or a product with no cost price, are left null rather than
 * defaulted to zero — a missing cost must read as "unknown", never as "free",
 * or every unpriced item inflates the reported margin.
 *
 * Swallows its own errors: this is reporting data and must not break an order
 * landing.
 */
export async function snapshotItemCosts(
  db: Database,
  tenantId: string,
  orderId: string
): Promise<number> {
  return linkOrderItems(db, tenantId, orderId);
}

/**
 * Match an order's items to the seller's catalogue, by SKU.
 *
 * Sets two things at once because they come from the same lookup:
 *
 *  - `product_id`, without which the item is an orphan. Inventory reservation
 *    skips items that are not linked, so a marketplace order could never move
 *    stock — the item arrived as a name and a SKU and nothing else.
 *  - `unit_cost`, captured now so a later supplier price change cannot rewrite
 *    this order's margin.
 *
 * Items with no matching product are left alone rather than guessed at. A
 * missing cost must read as unknown, never as zero, or unpriced items inflate
 * the reported margin.
 */
export async function linkOrderItems(
  db: Database,
  tenantId: string,
  orderId: string
): Promise<number> {
  try {
    const res = await db.execute(sql`
      UPDATE order_items oi
      SET product_id  = p.id,
          unit_cost   = COALESCE(oi.unit_cost, p.cost_price),
          cost_source = CASE
                          WHEN oi.unit_cost IS NULL AND p.cost_price IS NOT NULL
                          THEN 'snapshot' ELSE oi.cost_source
                        END
      FROM products p
      WHERE oi.order_id = ${orderId}
        AND p.tenant_id = ${tenantId}
        AND p.sku = oi.sku
        AND (oi.product_id IS NULL OR oi.unit_cost IS NULL)
    `);
    return res.rowCount ?? 0;
  } catch {
    return 0;
  }
}

/**
 * Fill in costs for orders that predate the snapshot.
 *
 * Marked `estimated`, because it uses today's cost price for a sale that
 * happened earlier. Reports say so rather than presenting it as fact.
 */
export async function backfillItemCosts(
  db: Database,
  tenantId: string
): Promise<{ filled: number; stillMissing: number }> {
  const res = await db.execute(sql`
    UPDATE order_items oi
    SET unit_cost = p.cost_price,
        cost_source = 'estimated'
    FROM products p, orders o
    WHERE oi.order_id = o.id
      AND o.tenant_id = ${tenantId}
      AND p.tenant_id = ${tenantId}
      AND p.sku = oi.sku
      AND p.cost_price IS NOT NULL
      AND oi.unit_cost IS NULL
  `);

  const [missing] = await db
    .select({ n: sql<number>`count(*)` })
    .from(orderItems)
    .where(and(isNull(orderItems.unitCost), eq(orderItems.orderId, orderItems.orderId)));

  return {
    filled: res.rowCount ?? 0,
    stillMissing: Number(missing?.n ?? 0),
  };
}
