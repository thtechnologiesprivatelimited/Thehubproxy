import { Hono } from "hono";
import { getDb } from "../../lib/db";
import { products, orders, orderItems } from "@repo/db/schema";
import { eq, and, ilike } from "drizzle-orm";
import { ondcAdapter } from "./adapter";
import type { BecknRequest, BecknItem } from "./types";
import crypto from "crypto";
import { checkOrderLimit, incrementOrderCount } from "../../lib/order-limit";
import { reserveInventory } from "../../lib/inventory-ops";

type HonoVars = { becknRequest: BecknRequest };
const ondc = new Hono<{ Variables: HonoVars }>();

// ---------- Middleware: parse & validate Beckn request ----------
ondc.use("/*", async (c, next) => {
  try {
    const body = (await c.req.json()) as BecknRequest;
    if (!body.context || !body.context.transaction_id) {
      return c.json({ error: "Missing Beckn context" }, 400);
    }
    c.set("becknRequest", body);
  } catch {
    return c.json({ error: "Invalid request body" }, 400);
  }
  await next();
  return;
});

// ---------- 1. Search — respond with matching catalog items ----------
ondc.post("/search", async (c) => {
  const req = c.get("becknRequest");
  const searchIntent = req.message?.intent;
  const searchQuery: string =
    searchIntent?.item?.descriptor?.name || "";
  const category: string = searchIntent?.category?.id || "";

  const db = getDb();

  // Build conditions for active products
  const conditions = [eq(products.isActive, true)];
  if (searchQuery) {
    conditions.push(ilike(products.name, `%${searchQuery}%`));
  }
  if (category) {
    conditions.push(eq(products.category, category));
  }

  const matchingProducts = await db
    .select()
    .from(products)
    .where(and(...conditions))
    .limit(50);

  // Convert to Beckn catalog format with real inventory
  const becknItems: BecknItem[] = [];
  for (const p of matchingProducts) {
    // Query actual inventory for this product
    const inv = await db.query.inventory.findFirst({
      where: (i, { eq: e }) => e(i.productId, p.id),
    });
    const availableStock = inv
      ? Math.max(0, inv.quantity - inv.reservedQuantity)
      : 0;

    becknItems.push({
      id: p.ondcItemId || p.id,
      descriptor: {
        name: p.name,
        short_desc: p.description?.slice(0, 200) || "",
        images: (p.images || []).map((url) => ({ url })),
      },
      price: {
        currency: "INR",
        value: p.price,
        listed_value: p.mrp || p.price,
      },
      category_id: p.category || "",
      quantity: {
        available: { count: availableStock },
      },
    });
  }

  const responseContext = ondcAdapter.createContext(
    "on_search",
    req.context.transaction_id,
    crypto.randomUUID(),
    req.context.bap_id,
    req.context.bap_uri
  );

  return c.json({
    context: responseContext,
    message: {
      catalog: {
        "bpp/descriptor": {
          name: "Sellvio Seller",
          short_desc: "Multichannel seller on Sellvio",
        },
        "bpp/providers": [
          {
            id: "sellvio-provider",
            descriptor: { name: "Sellvio Seller" },
            items: becknItems,
          },
        ],
      },
    },
  });
});

// ---------- 2. Select — quote for selected items ----------
ondc.post("/select", async (c) => {
  const req = c.get("becknRequest");
  const selectedItems: Array<{
    id: string;
    quantity?: { count?: number };
  }> = req.message?.order?.items || [];

  const db = getDb();
  let totalPrice = 0;
  const quotedItems: Array<{
    id: string;
    quantity: { count: number };
    price: { currency: string; value: string };
  }> = [];

  for (const item of selectedItems) {
    const product = await db.query.products.findFirst({
      where: (p, { eq: e }) => e(p.id, item.id),
    });

    if (product) {
      const price = parseFloat(product.price);
      const qty = item.quantity?.count || 1;
      totalPrice += price * qty;
      quotedItems.push({
        id: product.id,
        quantity: { count: qty },
        price: { currency: "INR", value: String(price) },
      });
    }
  }

  return c.json({
    context: ondcAdapter.createContext(
      "on_select",
      req.context.transaction_id,
      crypto.randomUUID(),
      req.context.bap_id,
      req.context.bap_uri
    ),
    message: {
      order: {
        items: quotedItems,
        quote: {
          price: { currency: "INR", value: String(totalPrice) },
          breakup: [
            {
              title: "Item total",
              price: { currency: "INR", value: String(totalPrice) },
            },
            {
              title: "Delivery",
              price: { currency: "INR", value: "0" },
            },
          ],
        },
      },
    },
  });
});

// ---------- 3. Init — initialize order ----------
ondc.post("/init", async (c) => {
  const req = c.get("becknRequest");
  const order = req.message?.order;

  return c.json({
    context: ondcAdapter.createContext(
      "on_init",
      req.context.transaction_id,
      crypto.randomUUID(),
      req.context.bap_id,
      req.context.bap_uri
    ),
    message: {
      order: {
        provider: { id: "sellvio-provider" },
        items: order?.items || [],
        billing: order?.billing,
        fulfillments: [
          {
            id: "fulfillment-1",
            type: "Delivery",
            end: order?.fulfillments?.[0]?.end,
            tracking: true,
          },
        ],
        quote: order?.quote,
        payment: {
          type: order?.payment?.type || "ON-ORDER",
          status: "NOT-PAID",
        },
      },
    },
  });
});

// ---------- 4. Confirm — confirm order, create in our system ----------
ondc.post("/confirm", async (c) => {
  const req = c.get("becknRequest");
  const order = req.message?.order;

  const db = getDb();

  // Find the ONDC-connected tenant
  const ondcChannel = await db.query.channels.findFirst({
    where: (ch, { eq: e }) => e(ch.type, "ondc"),
  });

  if (!ondcChannel) {
    return c.json({
      context: ondcAdapter.createContext("on_confirm", req.context.transaction_id, crypto.randomUUID(), req.context.bap_id, req.context.bap_uri),
      error: { message: "No ONDC seller registered" },
    });
  }

  // Never refuse a real order over billing. Rejecting an ONDC confirm tells
  // the buyer network the seller cannot fulfil, which costs them the sale and
  // their standing on the network — a far heavier penalty than the overage.
  const { allowed, current, limit } = await checkOrderLimit(ondcChannel.tenantId);
  if (!allowed) {
    console.warn(
      `[plan] tenant ${ondcChannel.tenantId} over order allowance (${current}/${limit}) — accepting anyway`
    );
  }

  const fulfillment = order?.fulfillments?.[0];
  const billing = order?.billing;
  const endAddress = fulfillment?.end?.location?.address;
  const isCodPayment = order?.payment?.type === "ON-FULFILLMENT";

  // Create order in our system
  const [newOrder] = await db
    .insert(orders)
    .values({
      tenantId: ondcChannel.tenantId,
      channel: "ondc",
      channelOrderId: req.context.transaction_id,
      orderNumber: `ONDC-${req.context.transaction_id.slice(-8).toUpperCase()}`,
      status: "confirmed",
      customerName: billing?.name || "ONDC Buyer",
      customerPhone:
        billing?.phone || fulfillment?.end?.contact?.phone || null,
      customerEmail: billing?.email || null,
      shippingAddress: endAddress
        ? `${endAddress.building || ""} ${endAddress.street || ""} ${endAddress.locality || ""}`.trim()
        : null,
      shippingCity: endAddress?.city || null,
      shippingState: endAddress?.state || null,
      shippingPincode: endAddress?.area_code || null,
      shippingCountry: "IN",
      subtotal: order?.quote?.price?.value || "0",
      totalAmount: order?.quote?.price?.value || "0",
      paymentStatus: isCodPayment ? "cod" : "paid",
      paymentMethod: isCodPayment ? "cod" : "prepaid",
      isCod: isCodPayment,
      orderedAt: new Date(),
      confirmedAt: new Date(),
    })
    .returning();

  // Create order items
  const items: Array<{
    id: string;
    descriptor?: { name?: string };
    quantity?: { count?: number };
    price?: { value?: string };
  }> = order?.items || [];

  for (const item of items) {
    await db.insert(orderItems).values({
      orderId: newOrder!.id,
      name: item.descriptor?.name || item.id,
      sku: item.id,
      quantity: item.quantity?.count || 1,
      unitPrice: item.price?.value || "0",
      totalPrice: String(
        parseFloat(item.price?.value || "0") *
          (item.quantity?.count || 1)
      ),
    });
  }

  // Increment order count for the tenant
  await incrementOrderCount(ondcChannel.tenantId);

  // Reserve inventory for this order (fire-and-forget)
  if (newOrder) {
    await reserveInventory(ondcChannel.tenantId, newOrder.id).catch(() => {});
  }

  // Auto-set SLA deadline for ONDC (24 hours)
  if (newOrder) {
    const slaDeadline = new Date(Date.now() + 24 * 60 * 60 * 1000);
    await db.update(orders).set({ slaDeadline }).where(eq(orders.id, newOrder.id));

  {
    const { snapshotItemCosts } = await import("../../modules/analytics/cost");
    await snapshotItemCosts(db, ondcChannel.tenantId, newOrder.id);
  }

    // Auto-run COD fraud check
    if (isCodPayment) {
      const { runCodFraudCheck } = await import("../../modules/cod/service");
      await runCodFraudCheck(newOrder.id, ondcChannel.tenantId).catch(() => {});
    }
  }

  return c.json({
    context: ondcAdapter.createContext(
      "on_confirm",
      req.context.transaction_id,
      crypto.randomUUID(),
      req.context.bap_id,
      req.context.bap_uri
    ),
    message: {
      order: {
        id: newOrder!.id,
        state: "Accepted",
        provider: { id: "sellvio-provider" },
        items: order?.items,
        billing: order?.billing,
        fulfillments: [
          {
            id: "fulfillment-1",
            type: "Delivery",
            state: { descriptor: { code: "Pending" } },
            tracking: true,
          },
        ],
        quote: order?.quote,
        payment: order?.payment,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    },
  });
});

// ---------- 5. Status — return order status ----------
ondc.post("/status", async (c) => {
  const req = c.get("becknRequest");
  const orderId: string | undefined = req.message?.order_id;

  const db = getDb();
  const order = await db.query.orders.findFirst({
    where: (o, { eq: e }) =>
      e(o.channelOrderId, req.context.transaction_id),
  });

  const statusMap: Record<string, string> = {
    pending: "Pending",
    confirmed: "Accepted",
    processing: "In-progress",
    ready_to_ship: "Packed",
    shipped: "Out-for-delivery",
    in_transit: "Out-for-delivery",
    out_for_delivery: "Out-for-delivery",
    delivered: "Order-delivered",
    cancelled: "Cancelled",
    returned: "Cancelled",
    rto: "Cancelled",
  };

  const becknState =
    statusMap[order?.status || "pending"] || "Pending";

  return c.json({
    context: ondcAdapter.createContext(
      "on_status",
      req.context.transaction_id,
      crypto.randomUUID(),
      req.context.bap_id,
      req.context.bap_uri
    ),
    message: {
      order: {
        id: order?.id || orderId,
        state: becknState,
        fulfillments: [
          {
            id: "fulfillment-1",
            type: "Delivery",
            state: { descriptor: { code: becknState } },
            tracking: !!order?.trackingNumber,
          },
        ],
        updated_at:
          order?.updatedAt?.toISOString() || new Date().toISOString(),
      },
    },
  });
});

// ---------- 6. Track — provide tracking info ----------
ondc.post("/track", async (c) => {
  const req = c.get("becknRequest");
  const db = getDb();

  const order = await db.query.orders.findFirst({
    where: (o, { eq: e }) =>
      e(o.channelOrderId, req.context.transaction_id),
  });

  return c.json({
    context: ondcAdapter.createContext(
      "on_track",
      req.context.transaction_id,
      crypto.randomUUID(),
      req.context.bap_id,
      req.context.bap_uri
    ),
    message: {
      tracking: {
        url: order?.trackingNumber
          ? `https://shiprocket.co/tracking/${order.trackingNumber}`
          : "",
        status: order?.trackingNumber ? "active" : "inactive",
      },
    },
  });
});

// ---------- 7. Cancel — handle cancellation ----------
ondc.post("/cancel", async (c) => {
  const req = c.get("becknRequest");
  const db = getDb();

  const order = await db.query.orders.findFirst({
    where: (o, { eq: e }) =>
      e(o.channelOrderId, req.context.transaction_id),
  });

  if (order) {
    await db
      .update(orders)
      .set({
        status: "cancelled",
        cancelledAt: new Date(),
      })
      .where(eq(orders.id, order.id));
  }

  return c.json({
    context: ondcAdapter.createContext(
      "on_cancel",
      req.context.transaction_id,
      crypto.randomUUID(),
      req.context.bap_id,
      req.context.bap_uri
    ),
    message: {
      order: {
        id: order?.id,
        state: "Cancelled",
        tags: [
          {
            code: "cancellation",
            list: [
              {
                code: "reason_id",
                value:
                  req.message?.cancellation_reason_id || "",
              },
            ],
          },
        ],
      },
    },
  });
});

// ---------- 8. Update — handle order updates ----------
ondc.post("/update", async (c) => {
  const req = c.get("becknRequest");

  return c.json({
    context: ondcAdapter.createContext(
      "on_update",
      req.context.transaction_id,
      crypto.randomUUID(),
      req.context.bap_id,
      req.context.bap_uri
    ),
    message: {
      order: {
        id: req.message?.order?.id,
        state: "Accepted",
      },
    },
  });
});

// ---------- 9. Rating — handle ratings ----------
ondc.post("/rating", async (c) => {
  const req = c.get("becknRequest");

  return c.json({
    context: ondcAdapter.createContext(
      "on_rating",
      req.context.transaction_id,
      crypto.randomUUID(),
      req.context.bap_id,
      req.context.bap_uri
    ),
    message: { feedback_ack: true },
  });
});

// ---------- 10. Support — provide support info ----------
ondc.post("/support", async (c) => {
  const req = c.get("becknRequest");

  return c.json({
    context: ondcAdapter.createContext(
      "on_support",
      req.context.transaction_id,
      crypto.randomUUID(),
      req.context.bap_id,
      req.context.bap_uri
    ),
    message: {
      support: {
        phone: "+91-9999999999",
        email: "support@sellvio.com",
        url: "https://sellvio.com/support",
      },
    },
  });
});

export { ondc as ondcRoutes };
