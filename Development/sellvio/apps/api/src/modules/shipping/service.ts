import { shiprocketAdapter } from "../../integrations/shiprocket/adapter";
import { getDb } from "../../lib/db";
import { decryptCredentials } from "../../lib/encryption";
import { shipments, orders, orderItems } from "@repo/db/schema";
import { recordStatusEvent } from "../orders/status-events";
import { eq } from "drizzle-orm";
import { pushOrderStatusToChannel } from "../../lib/sync-engine";

// Per-tenant token cache: tenantId -> { token, expiresAt }
const tokenCache = new Map<string, { token: string; expiresAt: number }>();

async function getShiprocketCredentials(tenantId: string): Promise<{ email: string; password: string }> {
  const db = getDb();
  const channel = await db.query.channels.findFirst({
    where: (ch, { eq: e, and: a }) => a(e(ch.tenantId, tenantId), e(ch.type, "shiprocket")),
  });

  if (channel?.credentials) {
    const creds = decryptCredentials(channel.credentials as Record<string, string>);
    if (creds.email && creds.password) return { email: creds.email, password: creds.password };
  }

  // Fallback to env vars (backward compatibility)
  return {
    email: process.env.SHIPROCKET_EMAIL || "",
    password: process.env.SHIPROCKET_PASSWORD || "",
  };
}

async function getShiprocketToken(tenantId: string): Promise<string> {
  const cached = tokenCache.get(tenantId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.token;
  }

  const { email, password } = await getShiprocketCredentials(tenantId);

  if (!email || !password)
    throw new Error("Shiprocket credentials not configured. Connect Shiprocket from Channels page.");

  const token = await shiprocketAdapter.authenticate({ email, password });
  // Shiprocket tokens are valid for 10 days; refresh at 9 to avoid expiry edge cases
  tokenCache.set(tenantId, {
    token,
    expiresAt: Date.now() + 9 * 24 * 60 * 60 * 1000,
  });
  return token;
}

export async function getShippingRates(
  tenantId: string,
  pickupPincode: string,
  deliveryPincode: string,
  weight: number,
  codAmount?: number
) {
  const token = await getShiprocketToken(tenantId);
  return shiprocketAdapter.getRates(
    token,
    pickupPincode,
    deliveryPincode,
    weight,
    codAmount
  );
}

/**
 * Is this pincode actually deliverable?
 *
 * The old version answered from the first two digits of the pincode and a
 * hardcoded list of eight exceptions — it told sellers "delivery available"
 * for places no courier serves. The only honest answer comes from asking the
 * courier, which is the same call that produces rates: couriers returned means
 * someone will carry it.
 */
export async function checkPincodeServiceable(
  tenantId: string,
  deliveryPincode: string,
  pickupPincodeInput?: string,
  weight = 0.5
) {
  const pin = deliveryPincode.replace(/\D/g, "");
  if (pin.length !== 6 || pin[0] === "0") {
    return { valid: false, serviceable: false, error: "Not a valid Indian pincode" };
  }

  let pickup = (pickupPincodeInput || "").replace(/\D/g, "");
  if (pickup.length !== 6) {
    const db = getDb();
    const warehouse = await db.query.warehouses.findFirst({
      where: (w, { eq: e, and: a }) =>
        a(e(w.tenantId, tenantId), e(w.isDefault, true)),
      columns: { pincode: true },
    });
    pickup = (warehouse?.pincode || "").replace(/\D/g, "");
  }

  if (pickup.length !== 6) {
    return {
      valid: true,
      serviceable: null,
      error: "Set a pickup pincode on your default warehouse before checking serviceability.",
    };
  }

  try {
    const rates = await getShippingRates(tenantId, pickup, pin, weight);
    const couriers = Array.isArray(rates) ? rates : [];
    return {
      valid: true,
      serviceable: couriers.length > 0,
      courierCount: couriers.length,
      message:
        couriers.length > 0
          ? `${couriers.length} courier${couriers.length === 1 ? "" : "s"} serve this pincode`
          : "No courier currently delivers here",
    };
  } catch (e) {
    // An unreachable courier is not the same as an unserviceable pincode, and
    // saying so would be a guess presented as a fact.
    return {
      valid: true,
      serviceable: null,
      error: e instanceof Error ? e.message : "Could not reach the courier to check",
    };
  }
}

export async function bookShipment(orderId: string, tenantId: string) {
  const db = getDb();

  // A marketplace that issues its own label has already arranged this parcel.
  // Booking a second one bills the seller twice and puts two AWBs on one box.
  // Checked before the courier token, so a channel-labelled order fails with
  // something the seller can act on rather than a Shiprocket error.
  const owned = await db.query.orders.findFirst({
    where: (o, { eq: e, and: a }) => a(e(o.id, orderId), e(o.tenantId, tenantId)),
    columns: { labelSource: true, trackingNumber: true },
  });
  if (owned?.labelSource === "channel") {
    throw new Error(
      `This marketplace issued its own label${owned.trackingNumber ? ` (${owned.trackingNumber})` : ""}. Ship it from their panel — booking here would create a second shipment.`
    );
  }

  const token = await getShiprocketToken(tenantId);

  // Get order details
  const order = await db.query.orders.findFirst({
    where: (o, { eq: e, and: a }) =>
      a(e(o.id, orderId), e(o.tenantId, tenantId)),
  });

  if (!order) throw new Error("Order not found");

  // Get order items
  const items = await db
    .select()
    .from(orderItems)
    .where(eq(orderItems.orderId, orderId));

  // Look up default warehouse for pickup location name
  const warehouse = await db.query.warehouses.findFirst({
    where: (w, { eq: e, and: a }) =>
      a(e(w.tenantId, tenantId), e(w.isDefault, true)),
  });
  const pickupLocation = warehouse?.name || "Primary";

  const result = await shiprocketAdapter.createShipment(token, {
    orderId: order.id,
    orderNumber: order.orderNumber,
    customerName: order.customerName,
    customerPhone: order.customerPhone || "",
    customerEmail: order.customerEmail || undefined,
    shippingAddress: order.shippingAddress || "",
    shippingCity: order.shippingCity || "",
    shippingState: order.shippingState || "",
    shippingPincode: order.shippingPincode || "",
    shippingCountry: order.shippingCountry || "IN",
    items: items.map((i) => ({
      name: i.name,
      sku: i.sku,
      quantity: i.quantity,
      unitPrice: parseFloat(i.unitPrice),
    })),
    paymentMethod: order.isCod ? "cod" : "prepaid",
    subtotal: parseFloat(order.subtotal),
    weight: 0.5, // Default weight — should come from product data
    length: 20,
    width: 15,
    height: 10,
    pickupLocation,
  });

  // Save shipment to database
  const [shipment] = await db
    .insert(shipments)
    .values({
      tenantId,
      orderId,
      aggregator: "shiprocket",
      aggregatorOrderId: result.shipmentId,
      courierName: result.courierName,
      trackingNumber: result.awbNumber,
      awbNumber: result.awbNumber,
      labelSource: "sellvio",
      status: "created",
    })
    .returning();

  // Update order with tracking info
  await db
    .update(orders)
    .set({
      shipmentId: shipment?.id,
      trackingNumber: result.awbNumber,
      courierName: result.courierName,
      labelSource: "sellvio",
      status: "ready_to_ship",
    })
    .where(eq(orders.id, orderId));

  await recordStatusEvent(db, {
    tenantId,
    orderId,
    status: "ready_to_ship",
    source: "system",
    sourceRef: result.awbNumber,
    raw: { courier: result.courierName },
  });

  // Push tracking info to the marketplace channel (fire-and-forget)
  if (order.channel && order.channelOrderId) {
    pushOrderStatusToChannel(
      tenantId,
      order.channel,
      order.channelOrderId,
      "shipped",
      result.awbNumber,
      result.courierName
    ).catch(() => {});
  }

  return { shipment, result };
}

export async function trackShipment(tenantId: string, awbNumber: string) {
  const token = await getShiprocketToken(tenantId);
  return shiprocketAdapter.track(token, awbNumber);
}

export async function getShipmentLabel(tenantId: string, shipmentId: string) {
  const token = await getShiprocketToken(tenantId);
  return shiprocketAdapter.getLabel(token, shipmentId);
}

export async function cancelShipment(shipmentId: string, tenantId: string) {
  const db = getDb();
  const token = await getShiprocketToken(tenantId);

  const shipment = await db.query.shipments.findFirst({
    where: (s, { eq: e, and: a }) =>
      a(e(s.id, shipmentId), e(s.tenantId, tenantId)),
  });

  if (!shipment) throw new Error("Shipment not found");

  const success = await shiprocketAdapter.cancelShipment(
    token,
    shipment.awbNumber || shipment.aggregatorOrderId || ""
  );

  if (!success) return { success: false, channelWarning: null };

  await db
    .update(shipments)
    .set({ status: "cancelled" })
    .where(eq(shipments.id, shipmentId));

  // Cancelling the courier booking without undoing the order left it sitting at
  // ready_to_ship carrying an AWB that no longer exists. The seller saw a
  // dispatch-ready order, the picker had a tracking number that would never
  // scan, and booking again was blocked by the stale shipment link.
  const order = shipment.orderId
    ? await db.query.orders.findFirst({
        where: (o, { eq: e }) => e(o.id, shipment.orderId!),
        columns: {
          id: true,
          status: true,
          channel: true,
          channelOrderId: true,
          trackingNumber: true,
        },
      })
    : null;

  let channelWarning: string | null = null;

  if (order) {
    await db
      .update(orders)
      .set({
        shipmentId: null,
        trackingNumber: null,
        courierName: null,
        labelSource: null,
        // Back to where it was before the label existed, so it re-enters the
        // dispatch queue rather than looking already handled.
        status: "confirmed",
      })
      .where(eq(orders.id, order.id));

    await recordStatusEvent(db, {
      tenantId,
      orderId: order.id,
      status: "confirmed",
      source: "seller",
      sourceRef: shipment.awbNumber ?? undefined,
      raw: { reason: "shipment cancelled", courier: shipment.courierName },
    });

    // Booking pushed "shipped" plus the AWB to the marketplace. That cannot be
    // taken back from here — an AWB that never scans reads as a false dispatch
    // and costs the seller their metrics. Say so instead of failing quietly.
    if (order.channel && order.channelOrderId && order.channel !== "offline") {
      channelWarning =
        `${order.channel} was already told this shipped as ${shipment.awbNumber ?? "an AWB"}. ` +
        `Book a new shipment and update the tracking number in their panel — ` +
        `a cancelled AWB that never scans counts against you.`;
    }
  }

  return { success: true, channelWarning };
}

/**
 * Token for scheduled jobs. Returns empty rather than throwing when the seller
 * has not connected Shiprocket, so one unconnected tenant cannot stop a sweep.
 */
export async function getShiprocketTokenFor(tenantId: string): Promise<string> {
  try {
    return await getShiprocketToken(tenantId);
  } catch {
    return "";
  }
}
