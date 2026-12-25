import { Hono } from "hono";
import { getDb } from "../../lib/db";

/**
 * Public order tracking — no auth. The order id is a random 24-hex token,
 * unguessable, and the response deliberately exposes no PII beyond the
 * customer's first name and destination city.
 */
const publicTrack = new Hono();

publicTrack.get("/track/:orderId", async (c) => {
  const orderId = c.req.param("orderId");
  if (!/^[a-f0-9]{20,32}$/i.test(orderId)) {
    return c.json({ error: "Not found" }, 404);
  }

  const db = getDb();
  const order = await db.query.orders.findFirst({
    where: (o, { eq }) => eq(o.id, orderId),
  });
  if (!order) return c.json({ error: "Not found" }, 404);

  const items = await db.query.orderItems.findMany({
    where: (oi, { eq }) => eq(oi.orderId, orderId),
    columns: { name: true, quantity: true },
  });

  const tenant = await db.query.tenants.findFirst({
    where: (t, { eq }) => eq(t.id, order.tenantId),
    columns: { name: true },
  });

  return c.json({
    orderNumber: order.orderNumber,
    sellerName: tenant?.name || "Seller",
    status: order.status,
    customerFirstName: (order.customerName || "").split(" ")[0] || null,
    city: order.shippingCity,
    courierName: order.courierName,
    trackingNumber: order.trackingNumber,
    items: items.map((i) => ({ name: i.name, quantity: i.quantity })),
    timeline: {
      orderedAt: order.orderedAt,
      confirmedAt: order.confirmedAt,
      shippedAt: order.shippedAt,
      deliveredAt: order.deliveredAt,
      cancelledAt: order.cancelledAt,
    },
  });
});

export { publicTrack as publicTrackRoutes };
