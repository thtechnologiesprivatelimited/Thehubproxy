import { Hono } from "hono";
import type { Context, Next } from "hono";
import { shopifyAdapter } from "./adapter";
import { getDb, getPoolDb } from "../../lib/db";
import { orders, orderItems } from "@repo/db/schema";
import { eq } from "drizzle-orm";
import { checkOrderLimit, incrementOrderCount } from "../../lib/order-limit";
import { reserveInventory } from "../../lib/inventory-ops";

type WebhookEnv = {
  Variables: {
    webhookBody: any;
    shopDomain: string;
  };
};

const webhooks = new Hono<WebhookEnv>();

// Verify webhook middleware
async function verifyShopifyWebhook(
  c: Context<WebhookEnv>,
  next: Next
) {
  const hmacHeader = c.req.header("X-Shopify-Hmac-Sha256");
  if (!hmacHeader) return c.json({ error: "Missing HMAC" }, 401);

  const rawBody = await c.req.text();
  const secret =
    process.env.SHOPIFY_WEBHOOK_SECRET ||
    process.env.SHOPIFY_API_SECRET;

  if (!secret) {
    console.error("[Shopify Webhook] No webhook secret configured. Rejecting request.");
    return c.json({ error: "Webhook not configured" }, 500);
  }

  if (!shopifyAdapter.verifyWebhook(rawBody, hmacHeader, secret)) {
    return c.json({ error: "Invalid HMAC" }, 401);
  }

  // Store parsed body and shop domain for handler
  let parsedBody;
  try {
    parsedBody = JSON.parse(rawBody);
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }
  c.set("webhookBody", parsedBody);
  c.set("shopDomain", c.req.header("X-Shopify-Shop-Domain") || "");
  await next();
  return;
}

webhooks.use("/*", verifyShopifyWebhook);

// Handle new order
webhooks.post("/orders/create", async (c) => {
  const order = c.get("webhookBody") as any;
  const shopDomain = c.get("shopDomain") as string;

  const db = getDb();

  // Idempotency: skip if this order already exists
  const existingOrder = await db.query.orders.findFirst({
    where: (o, { eq: e, and: a }) => a(
      e(o.channelOrderId, String(order.id)),
      e(o.channel, "shopify"),
    ),
  });

  if (existingOrder) {
    return c.json({ ok: true, duplicate: true });
  }

  // Find the channel for this shop domain (tenant-isolated via store URL)
  const channel = await db.query.channels.findFirst({
    where: (ch, { eq: e, and: a }) => a(
      e(ch.type, "shopify"),
      e(ch.storeUrl, shopDomain),
    ),
  });

  if (!channel) return c.json({ ok: true }); // Ignore if no channel found

  // Over the plan's order allowance the webhook used to answer 429 and drop
  // the order. Shopify retries a few times, gives up, and that order simply
  // never exists in Sellvio — no error the seller can see, just a sale missing
  // from a system they run their business on. Refusing to hold a seller's
  // orders hostage over billing: record the overage, keep ingesting, and let
  // the plan be settled in the billing screen where it belongs.
  const { allowed, current, limit } = await checkOrderLimit(channel.tenantId);
  if (!allowed) {
    console.warn(
      `[plan] tenant ${channel.tenantId} over order allowance (${current}/${limit}) — ingesting anyway`
    );
  }

  // Insert order + items in a transaction for atomicity
  const shipping = order.shipping_address;
  const shippingChargeTotal =
    order.shipping_lines
      ?.reduce(
        (s: number, l: any) => s + parseFloat(l.price || "0"),
        0
      )
      ?.toFixed(2) || "0";

  // Auto-accept prepaid orders; COD stays pending for fraud review
  const isCodOrder = order.gateway === "Cash on Delivery (COD)";
  const orderStatus = isCodOrder ? "pending" : "confirmed";

  let newOrder: typeof orders.$inferSelect | undefined;

  try {
    const txDb = getPoolDb();
    newOrder = await txDb.transaction(async (tx) => {
      const [insertedOrder] = await tx
        .insert(orders)
        .values({
          tenantId: channel.tenantId,
          channelId: channel.id,
          channelOrderId: String(order.id),
          channel: "shopify",
          orderNumber: `SHP-${order.order_number}`,
          status: orderStatus,
          confirmedAt: isCodOrder ? undefined : new Date(),
          customerName:
            `${order.customer?.first_name || ""} ${order.customer?.last_name || ""}`.trim() ||
            "Guest",
          customerEmail: order.email,
          customerPhone: order.customer?.phone || shipping?.phone,
          shippingAddress: shipping
            ? `${shipping.address1 || ""} ${shipping.address2 || ""}`.trim()
            : null,
          shippingCity: shipping?.city,
          shippingState: shipping?.province,
          shippingPincode: shipping?.zip,
          shippingCountry: shipping?.country_code || "IN",
          subtotal: order.subtotal_price,
          shippingCharge: shippingChargeTotal,
          totalAmount: order.total_price,
          paymentStatus:
            order.financial_status === "paid" ? "paid" : "pending",
          isCod: isCodOrder,
          orderedAt: new Date(order.created_at),
        })
        .returning();

      if (!insertedOrder) {
        throw new Error("Order insert returned no rows");
      }

      // Insert order items within the same transaction
      if (order.line_items?.length) {
        const itemValues = order.line_items.map((li: any) => ({
          orderId: insertedOrder.id,
          name: li.name,
          sku: li.sku || "",
          quantity: li.quantity,
          unitPrice: li.price,
          totalPrice: (parseFloat(li.price) * li.quantity).toFixed(2),
          channelItemId: String(li.id),
        }));

        await tx.insert(orderItems).values(itemValues);
      }

      return insertedOrder;
    });
  } catch (err) {
    console.error(
      `[Shopify Webhook] Order creation failed for Shopify order ${order.id}:`,
      err instanceof Error ? err.message : err
    );
    return c.json({ ok: false, error: "Order creation failed" }, 500);
  }

  // Increment order count for the tenant
  await incrementOrderCount(channel.tenantId);

  // Reserve inventory for this order
  await reserveInventory(channel.tenantId, newOrder!.id).catch((err) => {
    console.error(`[Inventory] Failed to reserve inventory for order ${newOrder!.id}:`, err instanceof Error ? err.message : err);
  });

  // Auto-set SLA deadline based on channel type
  const slaHours: Record<string, number> = {
    amazon: 24, flipkart: 24, meesho: 48, shopify: 72, ondc: 24, woocommerce: 72, manual: 72,
  };
  const hours = slaHours["shopify"] || 72;
  const slaDeadline = new Date(Date.now() + hours * 60 * 60 * 1000);
  await db.update(orders).set({ slaDeadline }).where(eq(orders.id, newOrder!.id));

  {
    const { snapshotItemCosts } = await import("../../modules/analytics/cost");
    await snapshotItemCosts(db, channel.tenantId, newOrder!.id);
  }

  // Auto-run COD fraud check
  if (isCodOrder) {
    const { runCodFraudCheck } = await import("../../modules/cod/service");
    await runCodFraudCheck(newOrder.id, channel.tenantId).catch((err) => {
      console.error(`[COD] Failed fraud check for order ${newOrder!.id}:`, err instanceof Error ? err.message : err);
    });
  }

  return c.json({ ok: true });
});

// Handle inventory update (placeholder for Inngest event-driven sync)
webhooks.post("/inventory/update", async (c) => {
  // Will be implemented with Inngest for event-driven sync
  return c.json({ ok: true });
});

export { webhooks as shopifyWebhookRoutes };
