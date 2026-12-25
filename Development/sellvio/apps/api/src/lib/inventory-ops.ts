import { getDb } from "./db";
import { inventory, inventoryLogs, productComponents } from "@repo/db/schema";
import { eq, and } from "drizzle-orm";
import { pushInventoryToAllChannels } from "./sync-engine";

type StockLine = { productId: string; quantity: number };

/**
 * What actually moves when one line of an order moves.
 *
 * A plain product moves itself. A bundle moves its components instead — a
 * "pack of 3" used to deduct one unit of the pack and nothing of the shirts
 * inside it, so stock read high right up until the shelf was empty.
 *
 * One level deep on purpose. A bundle inside a bundle is refused when
 * components are edited, so there is nothing deeper to walk.
 */
async function expandStockLines(
  tenantId: string,
  productId: string,
  quantity: number
): Promise<StockLine[]> {
  const db = getDb();
  const components = await db
    .select()
    .from(productComponents)
    .where(
      and(
        eq(productComponents.tenantId, tenantId),
        eq(productComponents.parentProductId, productId)
      )
    );

  if (components.length === 0) return [{ productId, quantity }];

  return components.map((c) => ({
    productId: c.componentProductId,
    quantity: c.quantity * quantity,
  }));
}

/**
 * Every stock line an order touches, merged so a product appearing in both a
 * bundle and on its own is moved once by the combined amount.
 */
async function orderStockLines(
  tenantId: string,
  orderId: string
): Promise<{ lines: StockLine[]; skipped: string[] }> {
  const db = getDb();
  const items = await db.query.orderItems.findMany({
    where: (oi, { eq: e }) => e(oi.orderId, orderId),
  });

  const merged = new Map<string, number>();
  const skipped: string[] = [];

  for (const item of items) {
    // Never resolved to a catalogue product, so it was never deducted either.
    if (!item.productId) {
      skipped.push(item.sku || item.name);
      continue;
    }
    const lines = await expandStockLines(
      tenantId,
      item.productId,
      item.quantity
    );
    for (const line of lines) {
      merged.set(
        line.productId,
        (merged.get(line.productId) ?? 0) + line.quantity
      );
    }
  }

  return {
    lines: [...merged].map(([productId, quantity]) => ({ productId, quantity })),
    skipped,
  };
}

/**
 * How many of a bundle can be sold, given what is on the shelf.
 *
 * Returns null for a product that is not a bundle — the caller then uses its
 * own inventory row. A bundle's own row is meaningless and is never counted.
 */
export async function bundleSellable(
  tenantId: string,
  parentProductId: string
): Promise<number | null> {
  const db = getDb();
  const components = await db
    .select()
    .from(productComponents)
    .where(
      and(
        eq(productComponents.tenantId, tenantId),
        eq(productComponents.parentProductId, parentProductId)
      )
    );

  if (components.length === 0) return null;

  let sellable = Infinity;
  for (const c of components) {
    const inv = await db.query.inventory.findFirst({
      where: (i, { eq: e, and: a }) =>
        a(
          e(i.productId, c.componentProductId),
          e(i.tenantId, tenantId),
          e(i.stockType, "good")
        ),
    });
    const available = inv ? Math.max(0, inv.quantity - inv.reservedQuantity) : 0;
    const perBundle = Math.max(1, c.quantity);
    sellable = Math.min(sellable, Math.floor(available / perBundle));
  }

  return Number.isFinite(sellable) ? sellable : 0;
}

/**
 * Publish a product's sellable count, and every bundle that contains it.
 *
 * Selling a component silently changed how many combos were really available
 * while the combo's listing kept advertising its old number.
 */
async function publishAvailability(tenantId: string, productId: string) {
  const db = getDb();

  const product = await db.query.products.findFirst({
    where: (p, { eq: e }) => e(p.id, productId),
  });
  if (!product) return;

  const inv = await db.query.inventory.findFirst({
    where: (i, { eq: e, and: a }) =>
      a(e(i.productId, productId), e(i.tenantId, tenantId), e(i.stockType, "good")),
  });
  if (inv) {
    const available = Math.max(0, inv.quantity - inv.reservedQuantity);
    pushInventoryToAllChannels(
      tenantId,
      product.id,
      product.sku,
      available
    ).catch(() => {});
  }

  const parents = await db
    .select()
    .from(productComponents)
    .where(
      and(
        eq(productComponents.tenantId, tenantId),
        eq(productComponents.componentProductId, productId)
      )
    );

  for (const parent of parents) {
    const sellable = await bundleSellable(tenantId, parent.parentProductId);
    if (sellable === null) continue;
    const bundleProduct = await db.query.products.findFirst({
      where: (p, { eq: e }) => e(p.id, parent.parentProductId),
    });
    if (!bundleProduct) continue;
    pushInventoryToAllChannels(
      tenantId,
      bundleProduct.id,
      bundleProduct.sku,
      sellable
    ).catch(() => {});
  }
}

/** The `good` row for a product — the only pool that is sellable. */
async function goodRow(tenantId: string, productId: string) {
  const db = getDb();
  return db.query.inventory.findFirst({
    where: (i, { eq: e, and: a }) =>
      a(e(i.productId, productId), e(i.tenantId, tenantId), e(i.stockType, "good")),
  });
}

/**
 * Reserve stock when an order is created, so availableStock
 * (quantity - reservedQuantity) reflects what is really sellable.
 */
export async function reserveInventory(tenantId: string, orderId: string) {
  const db = getDb();
  const { lines } = await orderStockLines(tenantId, orderId);

  for (const line of lines) {
    const inv = await goodRow(tenantId, line.productId);
    if (!inv) continue;

    await db
      .update(inventory)
      .set({ reservedQuantity: inv.reservedQuantity + line.quantity })
      .where(eq(inventory.id, inv.id));

    await publishAvailability(tenantId, line.productId);
  }
}

export async function unreserveInventory(tenantId: string, orderId: string) {
  const db = getDb();
  const { lines } = await orderStockLines(tenantId, orderId);

  for (const line of lines) {
    const inv = await goodRow(tenantId, line.productId);
    if (!inv) continue;

    await db
      .update(inventory)
      .set({
        reservedQuantity: Math.max(0, inv.reservedQuantity - line.quantity),
      })
      .where(eq(inventory.id, inv.id));

    await publishAvailability(tenantId, line.productId);
  }
}

export async function deductInventory(tenantId: string, orderId: string) {
  const db = getDb();
  const { lines } = await orderStockLines(tenantId, orderId);

  for (const line of lines) {
    const inv = await goodRow(tenantId, line.productId);
    if (!inv) continue;

    const prevQty = inv.quantity;
    const newQty = Math.max(0, prevQty - line.quantity);

    await db
      .update(inventory)
      .set({
        quantity: newQty,
        reservedQuantity: Math.max(0, inv.reservedQuantity - line.quantity),
      })
      .where(eq(inventory.id, inv.id));

    await db.insert(inventoryLogs).values({
      tenantId,
      productId: line.productId,
      warehouseId: inv.warehouseId,
      previousQuantity: prevQty,
      newQuantity: newQty,
      change: -line.quantity,
      reason: "order_shipped",
      referenceId: orderId,
      referenceType: "order",
    });

    await publishAvailability(tenantId, line.productId);
  }
}

/**
 * Put returned goods back into stock.
 *
 * The mirror of deductInventory, and the half that was missing: returns
 * recorded a `restockable` flag nobody acted on, so system availability sank
 * below real availability with every return and the seller quietly undersold.
 *
 * Condition decides which pool it lands in — resellable goods go back to
 * `good`, damaged ones to `bad`, where they stay off the sellable count
 * instead of being written off silently.
 */
export async function restockInventory(
  tenantId: string,
  orderId: string,
  condition: "good" | "bad" = "good",
  referenceId?: string
) {
  const db = getDb();
  const { lines, skipped } = await orderStockLines(tenantId, orderId);
  let restocked = 0;

  for (const line of lines) {
    const existing = await db.query.inventory.findFirst({
      where: (i, { eq: e, and: a }) =>
        a(
          e(i.productId, line.productId),
          e(i.tenantId, tenantId),
          e(i.stockType, condition)
        ),
    });

    if (existing) {
      const prevQty = existing.quantity;
      const newQty = prevQty + line.quantity;

      await db
        .update(inventory)
        .set({ quantity: newQty })
        .where(eq(inventory.id, existing.id));

      await db.insert(inventoryLogs).values({
        tenantId,
        productId: line.productId,
        warehouseId: existing.warehouseId,
        previousQuantity: prevQty,
        newQuantity: newQty,
        change: line.quantity,
        reason: condition === "good" ? "return_restocked" : "return_damaged",
        referenceId: referenceId ?? orderId,
        referenceType: "return",
      });
      restocked += line.quantity;
      if (condition === "good") await publishAvailability(tenantId, line.productId);
      continue;
    }

    // No row for this condition yet. Land it in the same warehouse the good
    // stock lives in rather than guessing, and skip if the product has never
    // been stocked anywhere — there is no warehouse to attribute it to.
    const anyRow = await db.query.inventory.findFirst({
      where: (i, { eq: e, and: a }) =>
        a(e(i.productId, line.productId), e(i.tenantId, tenantId)),
    });

    if (!anyRow) {
      skipped.push(line.productId);
      continue;
    }

    const [created] = await db
      .insert(inventory)
      .values({
        tenantId,
        productId: line.productId,
        warehouseId: anyRow.warehouseId,
        quantity: line.quantity,
        stockType: condition,
      })
      .returning();

    if (created) {
      await db.insert(inventoryLogs).values({
        tenantId,
        productId: line.productId,
        warehouseId: anyRow.warehouseId,
        previousQuantity: 0,
        newQuantity: line.quantity,
        change: line.quantity,
        reason: condition === "good" ? "return_restocked" : "return_damaged",
        referenceId: referenceId ?? orderId,
        referenceType: "return",
      });
      restocked += line.quantity;
      if (condition === "good") await publishAvailability(tenantId, line.productId);
    }
  }

  return { restocked, skipped };
}
