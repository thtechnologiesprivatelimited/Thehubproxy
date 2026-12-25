import { eq } from "drizzle-orm";
import { orders, orderItems, inventory, inventoryLogs } from "@repo/db/schema";
import type { Database } from "@repo/db";
import crypto from "crypto";

/**
 * A sale made in person.
 *
 * Recorded as an order rather than a bare stock decrement, so it flows through
 * everything that already keys off orders: revenue, cost of goods, the profit
 * report, GST invoicing and the status timeline. A shop sale carries no
 * marketplace commission and no shipping deduction, so it lands at full margin
 * — which is correct, and worth a seller seeing next to their marketplace
 * numbers.
 *
 * Delivered the moment it is handed over, because it was.
 */

export type OfflineLine = {
  productId: string;
  quantity: number;
  /** Overrides the catalogue price when the seller gave a discount. */
  unitPrice?: number;
};

export type OfflineSaleInput = {
  warehouseId: string;
  lines: OfflineLine[];
  paymentMethod: "cash" | "upi" | "card" | "other";
  customerName?: string;
  customerPhone?: string;
  note?: string;
};

export type OfflineSaleResult = {
  orderId: string;
  orderNumber: string;
  total: number;
  items: number;
  stockWarnings: string[];
};

export async function createOfflineSale(
  db: Database,
  tenantId: string,
  input: OfflineSaleInput
): Promise<OfflineSaleResult> {
  if (input.lines.length === 0) throw new Error("Nothing to sell");

  const resolved: Array<{
    productId: string;
    name: string;
    sku: string;
    quantity: number;
    unitPrice: number;
    costPrice: string | null;
  }> = [];

  for (const line of input.lines) {
    if (line.quantity <= 0) continue;
    const product = await db.query.products.findFirst({
      where: (p, { eq: e, and: a }) =>
        a(e(p.id, line.productId), e(p.tenantId, tenantId)),
      columns: { id: true, name: true, sku: true, price: true, costPrice: true },
    });
    if (!product) throw new Error("One of those products is not yours");

    resolved.push({
      productId: product.id,
      name: product.name,
      sku: product.sku,
      quantity: line.quantity,
      unitPrice: line.unitPrice ?? Number(product.price ?? 0),
      costPrice: product.costPrice,
    });
  }

  if (resolved.length === 0) throw new Error("Nothing to sell");

  const total = resolved.reduce((t, r) => t + r.unitPrice * r.quantity, 0);
  const now = new Date();
  const orderNumber = `OFF-${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;

  const [order] = await db
    .insert(orders)
    .values({
      tenantId,
      channel: "offline",
      channelOrderId: orderNumber,
      orderNumber,
      // Handed over in person, so it is delivered on arrival. This is also
      // what puts the sale into the profit report, which counts delivered
      // orders.
      status: "delivered",
      customerName: input.customerName?.trim() || "Walk-in customer",
      customerPhone: input.customerPhone?.trim() || null,
      subtotal: String(total),
      shippingCharge: "0",
      totalAmount: String(total),
      paymentStatus: "paid",
      paymentMethod: input.paymentMethod === "cash" ? "cod" : "prepaid",
      isCod: input.paymentMethod === "cash",
      orderedAt: now,
      deliveredAt: now,
    })
    .returning({ id: orders.id, orderNumber: orders.orderNumber });

  const orderId = order!.id;
  const stockWarnings: string[] = [];

  for (const r of resolved) {
    await db.insert(orderItems).values({
      orderId,
      productId: r.productId,
      name: r.name,
      sku: r.sku,
      quantity: r.quantity,
      unitPrice: String(r.unitPrice),
      totalPrice: String(r.unitPrice * r.quantity),
      // Cost captured now, same as a synced order, so margin is fixed at the
      // point of sale rather than moving with supplier prices.
      unitCost: r.costPrice,
      costSource: r.costPrice ? "snapshot" : null,
    });

    const inv = await db.query.inventory.findFirst({
      where: (i, { eq: e, and: a }) =>
        a(
          e(i.tenantId, tenantId),
          e(i.productId, r.productId),
          e(i.warehouseId, input.warehouseId)
        ),
    });

    if (!inv) {
      // Sell it anyway and say so. Refusing the sale because the shelf count
      // is missing would be the software arguing with the shopkeeper about
      // something already in the customer's hand.
      stockWarnings.push(`${r.name} is not stocked at this location`);
      continue;
    }

    const previous = inv.quantity;
    const next = previous - r.quantity;
    if (next < 0) {
      stockWarnings.push(
        `${r.name}: sold ${r.quantity} with only ${previous} on record`
      );
    }

    await db
      .update(inventory)
      .set({ quantity: Math.max(0, next), updatedAt: new Date() })
      .where(eq(inventory.id, inv.id));

    await db.insert(inventoryLogs).values({
      tenantId,
      productId: r.productId,
      warehouseId: input.warehouseId,
      previousQuantity: previous,
      newQuantity: Math.max(0, next),
      change: -r.quantity,
      reason: "Sold in person",
      referenceId: orderId,
      referenceType: "offline_sale",
    });
  }

  return {
    orderId,
    orderNumber: order!.orderNumber,
    total,
    items: resolved.length,
    stockWarnings,
  };
}
