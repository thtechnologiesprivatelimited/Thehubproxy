import { eq } from "drizzle-orm";
import { getDb } from "../../lib/db";
import { channels, orders, orderItems, syncLogs } from "@repo/db/schema";
import { decryptCredentials } from "../../lib/encryption";
import { withRetry } from "../../lib/retry";
import { recordStatusEvent } from "../orders/status-events";
import { mockAdapter, isDemoCredentials } from "../../integrations/_mock/adapter";
import type { ChannelAdapter } from "../../integrations/_base/channel-adapter";

type ChannelRow = typeof channels.$inferSelect;

async function getAdapter(type: string): Promise<ChannelAdapter | null> {
  switch (type) {
    case "shopify": {
      const { shopifyAdapter } = await import("../../integrations/shopify/adapter");
      return shopifyAdapter;
    }
    case "amazon": {
      const { amazonAdapter } = await import("../../integrations/amazon/adapter");
      return amazonAdapter;
    }
    case "flipkart": {
      const { flipkartAdapter } = await import("../../integrations/flipkart/adapter");
      return flipkartAdapter;
    }
    case "meesho": {
      const { meeshoAdapter } = await import("../../integrations/meesho/adapter");
      return meeshoAdapter;
    }
    case "woocommerce": {
      const { wooCommerceAdapter } = await import("../../integrations/woocommerce/adapter");
      return wooCommerceAdapter;
    }
    default:
      return null;
  }
}

async function freshToken(
  channelId: string,
  type: string,
  creds: Record<string, string>
): Promise<string> {
  if (isDemoCredentials(creds)) return "demo";
  if (type === "amazon") {
    const { refreshAmazonToken } = await import("../../lib/token-refresh");
    return refreshAmazonToken(channelId, creds);
  }
  if (type === "flipkart") {
    const { refreshFlipkartToken } = await import("../../lib/token-refresh");
    return refreshFlipkartToken(channelId, creds);
  }
  return creds.accessToken || creds.apiToken || creds.apiKey || "";
}

const STATUS_MAP: Record<string, string> = {
  pending: "pending",
  confirmed: "confirmed",
  processing: "processing",
  delivered: "delivered",
  cancelled: "cancelled",
  returned: "returned",
};

/** Pull new orders for one channel. Returns how many were created. */
export async function syncChannelOrders(channel: ChannelRow): Promise<number> {
  const db = getDb();
  const creds = channel.credentials
    ? decryptCredentials(channel.credentials as Record<string, string>)
    : null;
  if (!creds) return 0;

  const isDemo = isDemoCredentials(creds);
  const adapter = isDemo ? mockAdapter : await getAdapter(channel.type);
  if (!adapter) return 0;

  const token = await freshToken(channel.id, channel.type, creds);
  if (!token) return 0;

  const domain = creds.shop || creds.shopDomain || creds.sellerId || "";
  const since = channel.lastSyncAt || new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

  const pulled = await withRetry(() => adapter.pullOrders(token, domain, since), {
    maxRetries: 2,
  });

  let created = 0;
  for (const co of pulled) {
    const existing = await db.query.orders.findFirst({
      where: (o, { eq: e, and: a }) =>
        a(e(o.tenantId, channel.tenantId), e(o.channelOrderId, co.channelOrderId)),
    });
    if (existing) continue;

    const isCod = co.paymentMethod === "Cash on Delivery (COD)";
    const [newOrder] = await db
      .insert(orders)
      .values({
        tenantId: channel.tenantId,
        channelId: channel.id,
        channelOrderId: co.channelOrderId,
        channel: channel.type,
        orderNumber: `${channel.type.toUpperCase().slice(0, 3)}-${co.orderNumber}`,
        status: (STATUS_MAP[co.status] || "pending") as never,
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
      })
      .returning();

    if (newOrder && co.lineItems) {
      for (const li of co.lineItems) {
        await db.insert(orderItems).values({
          orderId: newOrder.id,
          name: li.name,
          sku: li.sku || "",
          quantity: li.quantity,
          unitPrice: String(li.unitPrice),
          totalPrice: String(li.totalPrice),
        });
      }
    }

    // The marketplace's own opening claim about this order
    if (newOrder) {
      await recordStatusEvent(db, {
        tenantId: channel.tenantId,
        orderId: newOrder.id,
        status: co.status,
        source: "marketplace",
        sourceRef: co.channelOrderId,
        occurredAt: co.orderedAt,
      });
    }

    // Link items to the catalogue and capture their cost, then hold the stock.
    // Reservation only works on linked items, which is why this runs first —
    // marketplace orders were never moving inventory at all.
    if (newOrder) {
      const { linkOrderItems } = await import("../analytics/cost");
      await linkOrderItems(db, channel.tenantId, newOrder.id);

      const { reserveInventory } = await import("../../lib/inventory-ops");
      await reserveInventory(channel.tenantId, newOrder.id).catch(() => {});
    }

    // Count first, score second: the scorer discounts the current order from
    // "previous", which only works if it is already in the counters.
    if (newOrder) {
      const { bumpRiskSignals } = await import("../cod/risk-stats");
      await bumpRiskSignals(db, channel.tenantId, newOrder, ["orders"]);
    }

    // Score COD orders as they land, same as the manual path
    if (newOrder && isCod) {
      const { runCodFraudCheck } = await import("../cod/service");
      await runCodFraudCheck(newOrder.id, channel.tenantId).catch(() => {});
    }

    created++;
  }

  await db
    .update(channels)
    .set({ lastSyncAt: new Date(), lastError: null })
    .where(eq(channels.id, channel.id));

  return created;
}


/**
 * Pull orders from the seller's Shiprocket account.
 *
 * This is the route around marketplace developer approval. Sellers already
 * connect Amazon, Flipkart and the rest to Shiprocket for shipping, so their
 * orders are sitting there. Reading them here means a seller is fully
 * operational with credentials they already have, while Amazon SP-API
 * registration takes weeks.
 */
export async function syncShiprocketOrders(channel: ChannelRow): Promise<number> {
  const db = getDb();
  const { shiprocketAdapter } = await import("../../integrations/shiprocket/adapter");
  const { getShiprocketTokenFor } = await import("../shipping/service");

  const token = await getShiprocketTokenFor(channel.tenantId);
  if (!token) return 0;

  const since = channel.lastSyncAt || new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const pulled = await withRetry(() => shiprocketAdapter.pullOrders(token, since), {
    maxRetries: 2,
  });

  let created = 0;
  for (const o of pulled) {
    const existing = await db.query.orders.findFirst({
      where: (ord, { eq: e, and: a }) =>
        a(e(ord.tenantId, channel.tenantId), e(ord.channelOrderId, o.channelOrderId)),
    });
    if (existing) continue;

    const [newOrder] = await db
      .insert(orders)
      .values({
        tenantId: channel.tenantId,
        channelId: channel.id,
        channelOrderId: o.channelOrderId,
        // Keep the real storefront so the seller sees Amazon, not Shiprocket
        channel: o.sourceChannel,
        orderNumber: o.orderNumber,
        status: "pending" as never,
        customerName: o.customerName || "Customer",
        customerEmail: o.customerEmail || null,
        customerPhone: o.customerPhone || null,
        shippingAddress: o.address || null,
        shippingCity: o.city || null,
        shippingState: o.state || null,
        shippingPincode: o.pincode || null,
        shippingCountry: "IN",
        subtotal: String(o.total),
        shippingCharge: "0",
        totalAmount: String(o.total),
        paymentStatus: o.isCod ? "pending" : "paid",
        paymentMethod: o.isCod ? "cod" : "prepaid",
        isCod: o.isCod,
        orderedAt: o.orderedAt,
      })
      .returning();

    if (newOrder) {
      await recordStatusEvent(db, {
        tenantId: channel.tenantId,
        orderId: newOrder.id,
        status: "pending",
        source: "marketplace",
        sourceRef: o.channelOrderId,
        occurredAt: o.orderedAt,
        raw: { via: "shiprocket", sourceChannel: o.sourceChannel },
      });

      for (const it of o.items) {
        await db.insert(orderItems).values({
          orderId: newOrder.id,
          name: it.name,
          sku: it.sku,
          quantity: it.quantity,
          unitPrice: String(it.unitPrice),
          totalPrice: String(it.unitPrice * it.quantity),
        });
      }
      const { linkOrderItems } = await import("../analytics/cost");
      await linkOrderItems(db, channel.tenantId, newOrder.id);

      const { reserveInventory } = await import("../../lib/inventory-ops");
      await reserveInventory(channel.tenantId, newOrder.id).catch(() => {});

      const { bumpRiskSignals } = await import("../cod/risk-stats");
      await bumpRiskSignals(db, channel.tenantId, newOrder, ["orders"]);

      if (o.isCod) {
        const { runCodFraudCheck } = await import("../cod/service");
        await runCodFraudCheck(newOrder.id, channel.tenantId).catch(() => {});
      }
      created++;
    }
  }

  await db
    .update(channels)
    .set({ lastSyncAt: new Date(), lastError: null })
    .where(eq(channels.id, channel.id));

  return created;
}

export type AutoSyncResult = {
  channelsProcessed: number;
  ordersCreated: number;
  /** Channels that deliver by webhook and cannot be polled. */
  skippedPushOnly: number;
  failures: Array<{ channelId: string; type: string; error: string }>;
};

/**
 * Pull orders for every connected channel across all tenants.
 * Called on a schedule so sellers do not have to press Sync themselves.
 *
 * Demo channels are skipped: the mock adapter mints new orders on every call,
 * so a scheduled run would bury a demo account in hundreds of fake orders.
 * Those stay on the manual button, where they are a deliberate demo moment.
 */
export async function runAutoSync(): Promise<AutoSyncResult> {
  const db = getDb();
  const connected = await db.query.channels.findMany({
    where: (ch, { eq: e, and: a }) => a(e(ch.status, "connected"), e(ch.isActive, true)),
  });

  const result: AutoSyncResult = {
    channelsProcessed: 0,
    ordersCreated: 0,
    skippedPushOnly: 0,
    failures: [],
  };

  for (const channel of connected) {
    const creds = channel.credentials
      ? decryptCredentials(channel.credentials as Record<string, string>)
      : null;
    if (!creds || isDemoCredentials(creds)) continue;

    // A push-only channel has nothing to poll. Asking anyway burns a request
    // per cycle and always finds nothing.
    const adapter = await getAdapter(channel.type);
    if (adapter?.capabilities && !adapter.capabilities.polling) {
      result.skippedPushOnly++;
      continue;
    }

    try {
      const created =
        channel.type === "shiprocket"
          ? await syncShiprocketOrders(channel)
          : await syncChannelOrders(channel);
      result.channelsProcessed++;
      result.ordersCreated += created;
      if (created > 0) {
        await db
          .insert(syncLogs)
          .values({
            tenantId: channel.tenantId,
            channel: channel.type,
            action: "auto_sync_orders",
            status: "success",
          } as never)
          .catch(() => {});
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Sync failed";
      result.failures.push({ channelId: channel.id, type: channel.type, error: message });
      await db
        .update(channels)
        .set({ lastError: message, status: "error" })
        .where(eq(channels.id, channel.id))
        .catch(() => {});
      await db
        .insert(syncLogs)
        .values({
          tenantId: channel.tenantId,
          channel: channel.type,
          action: "auto_sync_orders",
          status: "failed",
          errorMessage: message,
        } as never)
        .catch(() => {});
    }
  }

  return result;
}
