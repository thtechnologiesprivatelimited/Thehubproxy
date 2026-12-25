import { eq } from "drizzle-orm";
import { channels, orders, orderItems } from "@repo/db/schema";
import type { Database } from "@repo/db";
import type { ChannelOrder } from "../integrations/_base/channel-adapter";
import { dispatchDeadline } from "../modules/orders/sla";

/**
 * The single path an order takes into Sellvio, whoever brought it.
 *
 * Polling, a webhook and a CSV import all land here. Previously each had its
 * own copy of this logic, which is how the Amazon connector shipped returning
 * empty line items on every order while the Shopify path was fine — the bug
 * lived in one copy and nothing compared them.
 *
 * Everything downstream depends on the work done here: linking items to the
 * catalogue is what lets stock move and cost be captured, and skipping it
 * leaves an order that looks complete and silently does neither.
 */

type ChannelRow = typeof channels.$inferSelect;

/**
 * Whether every line of an order can be covered by stock on hand.
 *
 * Unlinked items — a SKU that matches nothing in the catalogue — count as
 * unavailable rather than available. Guessing generously here is what puts an
 * order into the seller's queue that they cannot actually ship.
 */
async function hasStockFor(
  db: Database,
  tenantId: string,
  co: ChannelOrder
): Promise<boolean> {
  for (const li of co.lineItems ?? []) {
    if (!li.sku) return false;
    const product = await db.query.products.findFirst({
      where: (p, { eq: e, and: a }) => a(e(p.tenantId, tenantId), e(p.sku, li.sku)),
      columns: { id: true },
    });
    if (!product) return false;

    const rows = await db.query.inventory.findMany({
      where: (i, { eq: e, and: a }) =>
        a(e(i.tenantId, tenantId), e(i.productId, product.id)),
      columns: { quantity: true, reservedQuantity: true },
    });
    const available = rows.reduce(
      (t, r) => t + Math.max(0, r.quantity - r.reservedQuantity),
      0
    );
    if (available < li.quantity) return false;
  }
  return true;
}

const STATUS_MAP: Record<string, string> = {
  pending: "pending",
  confirmed: "confirmed",
  processing: "processing",
  ready_to_ship: "ready_to_ship",
  shipped: "shipped",
  in_transit: "in_transit",
  delivered: "delivered",
  cancelled: "cancelled",
  returned: "returned",
  rto: "rto",
};

export type IngestResult =
  | { created: true; orderId: string }
  | { created: false; reason: "duplicate" | "error"; orderId?: string };

export async function ingestChannelOrder(
  db: Database,
  channel: ChannelRow,
  co: ChannelOrder,
  opts: { touchLastSync?: boolean } = {}
): Promise<IngestResult> {
  try {
    const existing = await db.query.orders.findFirst({
      where: (o, { eq: e, and: a }) =>
        a(
          e(o.tenantId, channel.tenantId),
          e(o.channel, channel.type),
          e(o.channelOrderId, co.channelOrderId)
        ),
      columns: { id: true },
    });
    if (existing) return { created: false, reason: "duplicate", orderId: existing.id };

    const isCod =
      co.paymentMethod === "Cash on Delivery (COD)" ||
      /cod|cash/i.test(co.paymentMethod ?? "");

    // How this channel's orders are accepted. Default matches how every
    // channel behaved before this existed.
    const acceptMode = channel.acceptMode || "auto";
    let status = (STATUS_MAP[co.status] || "pending") as string;

    if (acceptMode === "manual") {
      status = "unverified";
    } else if (acceptMode === "inventory") {
      // Confirm only what can actually be fulfilled. Accepting an order the
      // shelf cannot cover is how a seller ends up cancelling on the
      // marketplace, which costs them a metric they cannot repair.
      const canFulfil = await hasStockFor(db, channel.tenantId, co);
      status = canFulfil ? "confirmed" : "unverified";
    }

    // A channel that sent its own tracking number labelled this parcel itself.
    const channelLabelled = Boolean(
      (co as { trackingNumber?: string }).trackingNumber
    );

    const [newOrder] = await db
      .insert(orders)
      .values({
        tenantId: channel.tenantId,
        channelId: channel.id,
        channelOrderId: co.channelOrderId,
        channel: channel.type,
        orderNumber: `${channel.type.toUpperCase().slice(0, 3)}-${co.orderNumber}`,
        status: status as never,
        customerName: co.customerName,
        customerEmail: co.customerEmail || null,
        customerPhone: co.customerPhone || null,
        shippingAddress: co.shippingAddress?.address || null,
        shippingCity: co.shippingAddress?.city || null,
        shippingState: co.shippingAddress?.state || null,
        shippingPincode: co.shippingAddress?.pincode || null,
        shippingCountry: co.shippingAddress?.country || "IN",
        subtotal: String(co.subtotal),
        shippingCharge: String(co.shippingCharge),
        totalAmount: String(co.totalAmount),
        paymentStatus: co.paymentStatus === "paid" ? "paid" : "pending",
        paymentMethod: isCod ? "cod" : "prepaid",
        isCod,
        orderedAt: co.orderedAt,
        // Set on arrival. The old flow only computed this when someone called
        // autoSetSla, which nothing in the app ever did — so no order had a
        // dispatch deadline at all.
        slaDeadline: dispatchDeadline(
          co.orderedAt,
          channel.type,
          channel.slaHours
        ),
        trackingNumber: (co as { trackingNumber?: string }).trackingNumber ?? null,
        labelSource: channelLabelled ? "channel" : null,
      })
      .returning({ id: orders.id });

    const orderId = newOrder!.id;

    for (const li of co.lineItems ?? []) {
      await db.insert(orderItems).values({
        orderId,
        name: li.name,
        sku: li.sku || "",
        quantity: li.quantity,
        unitPrice: String(li.unitPrice),
        totalPrice: String(li.totalPrice),
      });
    }

    // Order matters. Items must be linked to the catalogue before stock can be
    // reserved, and the risk score reads counters that must already include
    // this order.
    const { linkOrderItems } = await import("../modules/analytics/cost");
    await linkOrderItems(db, channel.tenantId, orderId);

    const { reserveInventory } = await import("./inventory-ops");
    await reserveInventory(channel.tenantId, orderId).catch(() => {});

    const { recordStatusEvent } = await import("../modules/orders/status-events");
    await recordStatusEvent(db, {
      tenantId: channel.tenantId,
      orderId,
      status: co.status,
      source: "marketplace",
      sourceRef: co.channelOrderId,
      occurredAt: co.orderedAt,
    });

    const { bumpRiskSignals } = await import("../modules/cod/risk-stats");
    await bumpRiskSignals(
      db,
      channel.tenantId,
      {
        customerPhone: co.customerPhone,
        shippingPincode: co.shippingAddress?.pincode,
        shippingAddress: co.shippingAddress?.address,
      },
      ["orders"]
    );

    if (isCod) {
      const { runCodFraudCheck } = await import("../modules/cod/service");
      await runCodFraudCheck(orderId, channel.tenantId).catch(() => {});
    }

    if (opts.touchLastSync) {
      await db
        .update(channels)
        .set({ lastSyncAt: new Date(), lastError: null })
        .where(eq(channels.id, channel.id));
    }

    return { created: true, orderId };
  } catch {
    return { created: false, reason: "error" };
  }
}
