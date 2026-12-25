import { orders, orderItems } from "@repo/db/schema";
import type { Database } from "@repo/db";
import { parseOrderCsv } from "./order-import";

/**
 * Turn a marketplace export into orders.
 *
 * Re-importing the same file is safe: an order already present for that
 * channel is skipped, not duplicated. Sellers export overlapping date ranges
 * constantly, and a duplicated order would corrupt both stock and revenue.
 */

export type OrderImportResult = {
  channel: string;
  rowsRead: number;
  ordersInFile: number;
  created: number;
  duplicates: number;
  failed: number;
  itemsLinked: number;
  warnings: string[];
  sample: string[];
};

const STATUS_MAP: Record<string, string> = {
  delivered: "delivered",
  shipped: "shipped",
  dispatched: "shipped",
  intransit: "in_transit",
  "in transit": "in_transit",
  cancelled: "cancelled",
  canceled: "cancelled",
  returned: "returned",
  rto: "rto",
  pending: "pending",
  ready_to_ship: "ready_to_ship",
  "ready to ship": "ready_to_ship",
};

function mapStatus(raw: string | null): string {
  if (!raw) return "pending";
  const key = raw.trim().toLowerCase();
  return STATUS_MAP[key] ?? (/deliver/i.test(key) ? "delivered" : "pending");
}

export async function importOrdersCsv(
  db: Database,
  tenantId: string,
  channel: string,
  csvData: string
): Promise<OrderImportResult> {
  const parsed = parseOrderCsv(csvData);

  const result: OrderImportResult = {
    channel,
    rowsRead: parsed.rowsRead,
    ordersInFile: parsed.orders.length,
    created: 0,
    duplicates: 0,
    failed: 0,
    itemsLinked: 0,
    warnings: [...parsed.warnings],
    sample: [],
  };

  const { linkOrderItems } = await import("../analytics/cost");
  const { reserveInventory } = await import("../../lib/inventory-ops");
  const { runCodFraudCheck } = await import("../cod/service");
  const { recordStatusEvent } = await import("../orders/status-events");
  const { bumpRiskSignals } = await import("../cod/risk-stats");

  for (const o of parsed.orders) {
    try {
      const existing = await db.query.orders.findFirst({
        where: (ord, { eq: e, and: a }) =>
          a(
            e(ord.tenantId, tenantId),
            e(ord.channel, channel),
            e(ord.channelOrderId, o.channelOrderId)
          ),
        columns: { id: true },
      });
      if (existing) {
        result.duplicates++;
        continue;
      }

      const status = mapStatus(o.status);
      const orderedAt = o.orderedAt ?? new Date();

      const [created] = await db
        .insert(orders)
        .values({
          tenantId,
          channel,
          channelOrderId: o.channelOrderId,
          orderNumber: o.channelOrderId,
          status: status as never,
          customerName: o.customerName || "Customer",
          customerPhone: o.customerPhone,
          shippingAddress: o.address,
          shippingCity: o.city,
          shippingState: o.state,
          shippingPincode: o.pincode,
          shippingCountry: "IN",
          subtotal: String(o.total),
          shippingCharge: "0",
          totalAmount: String(o.total),
          paymentStatus: o.isCod ? "pending" : "paid",
          paymentMethod: o.isCod ? "cod" : "prepaid",
          isCod: o.isCod,
          orderedAt,
          // Only a delivered order carries a delivery date; guessing one would
          // put the order straight into the profit report and the retention
          // window under a date that never happened.
          deliveredAt: status === "delivered" ? orderedAt : null,
        })
        .returning({ id: orders.id });

      const orderId = created!.id;

      for (const line of o.lines) {
        await db.insert(orderItems).values({
          orderId,
          name: line.name,
          sku: line.sku,
          quantity: line.quantity,
          unitPrice: String(Math.round(line.unitPrice * 100) / 100),
          totalPrice: String(
            Math.round(line.unitPrice * line.quantity * 100) / 100
          ),
        });
      }

      result.itemsLinked += await linkOrderItems(db, tenantId, orderId);
      await reserveInventory(tenantId, orderId).catch(() => {});
      await bumpRiskSignals(db, tenantId, {
        customerPhone: o.customerPhone,
        shippingPincode: o.pincode,
        shippingAddress: o.address,
      }, ["orders"]);

      await recordStatusEvent(db, {
        tenantId,
        orderId,
        status: o.status || status,
        source: "marketplace",
        sourceRef: o.channelOrderId,
        occurredAt: orderedAt,
        raw: { via: "csv_import" },
      });

      if (o.isCod) {
        await runCodFraudCheck(orderId, tenantId).catch(() => {});
      }

      result.created++;
      if (result.sample.length < 5) result.sample.push(o.channelOrderId);
    } catch {
      result.failed++;
    }
  }

  if (result.duplicates > 0) {
    result.warnings.push(
      `${result.duplicates} order(s) were already imported and were left alone.`
    );
  }
  if (result.itemsLinked === 0 && result.created > 0) {
    result.warnings.push(
      "No items matched a product by SKU, so these orders carry no cost and did not move stock. Check the SKUs in your catalogue."
    );
  }

  return result;
}
