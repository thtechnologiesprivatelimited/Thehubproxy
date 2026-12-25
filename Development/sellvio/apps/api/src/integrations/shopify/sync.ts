import { shopifyAdapter } from "./adapter";
import { getDb } from "../../lib/db";
import {
  products,
  orders,
  orderItems,
  channels,
  inventory,
  skuMappings,
} from "@repo/db/schema";
import { eq, and } from "drizzle-orm";
import { decryptCredentials } from "../../lib/encryption";
import { withRetry } from "../../lib/retry";

/**
 * Sync products from Shopify into our catalog.
 * - Pulls all products from Shopify
 * - Creates new products or updates existing ones (matched by shopifyProductId)
 * - Creates SKU mappings
 * - Returns count of created/updated
 */
export async function syncShopifyProducts(
  channelId: string,
  tenantId: string
) {
  const db = getDb();

  // Get channel credentials
  const channel = await db.query.channels.findFirst({
    where: (ch, { eq: e, and: a }) =>
      a(e(ch.id, channelId), e(ch.tenantId, tenantId)),
  });

  if (!channel?.credentials)
    throw new Error("Channel not found or no credentials");

  const creds = decryptCredentials(channel.credentials!) as { accessToken: string; shop: string };

  // Update channel status to syncing
  await db
    .update(channels)
    .set({ status: "syncing" })
    .where(eq(channels.id, channelId));

  try {
    const shopifyProducts = await withRetry(
      () => shopifyAdapter.pullProducts(creds.accessToken, creds.shop),
      { maxRetries: 3 }
    );

    let created = 0;
    let updated = 0;

    for (const sp of shopifyProducts) {
      // Check if product already exists by shopifyProductId
      const existing = await db.query.products.findFirst({
        where: (p, { eq: e, and: a }) =>
          a(
            e(p.tenantId, tenantId),
            e(p.shopifyProductId, sp.channelProductId)
          ),
      });

      if (existing) {
        // Update existing product
        await db
          .update(products)
          .set({
            name: sp.name,
            price: String(sp.price),
            description: sp.description || undefined,
            images: sp.images || [],
          })
          .where(eq(products.id, existing.id));
        updated++;
      } else {
        // Create new product
        const [newProduct] = await db
          .insert(products)
          .values({
            tenantId,
            name: sp.name,
            sku: sp.sku || `SHP-${sp.channelProductId}`,
            price: String(sp.price),
            description: sp.description || undefined,
            images: sp.images || [],
            shopifyProductId: sp.channelProductId,
            isActive: true,
          })
          .returning();

        if (newProduct) {
          // Create SKU mapping
          await db.insert(skuMappings).values({
            tenantId,
            productId: newProduct.id,
            channel: "shopify",
            channelSku: sp.sku || "",
            channelProductId: sp.channelProductId,
          });

          // Create initial inventory record (get default warehouse)
          const defaultWarehouse = await db.query.warehouses.findFirst({
            where: (w, { eq: e, and: a }) =>
              a(e(w.tenantId, tenantId), e(w.isDefault, true)),
          });

          if (
            defaultWarehouse &&
            sp.variants?.[0]?.inventoryQuantity !== undefined
          ) {
            await db.insert(inventory).values({
              tenantId,
              productId: newProduct.id,
              warehouseId: defaultWarehouse.id,
              quantity: sp.variants[0].inventoryQuantity,
            });
          }

          created++;
        }
      }
    }

    // Update channel status back to connected + update lastSyncAt
    await db
      .update(channels)
      .set({
        status: "connected",
        lastSyncAt: new Date(),
        lastError: null,
      })
      .where(eq(channels.id, channelId));

    return { created, updated, total: shopifyProducts.length };
  } catch (error) {
    // Set channel to error state
    await db
      .update(channels)
      .set({
        status: "error",
        lastError:
          error instanceof Error ? error.message : "Unknown error",
      })
      .where(eq(channels.id, channelId));
    throw error;
  }
}

/**
 * Sync orders from Shopify into our orders table.
 * - Pulls orders since last sync (or last 30 days if first sync)
 * - Creates new orders (skips existing by channelOrderId)
 * - Creates order items
 * - Returns count
 */
export async function syncShopifyOrders(
  channelId: string,
  tenantId: string
) {
  const db = getDb();

  const channel = await db.query.channels.findFirst({
    where: (ch, { eq: e, and: a }) =>
      a(e(ch.id, channelId), e(ch.tenantId, tenantId)),
  });

  if (!channel?.credentials)
    throw new Error("Channel not found or no credentials");

  const creds = decryptCredentials(channel.credentials!) as { accessToken: string; shop: string };

  // Update status
  await db
    .update(channels)
    .set({ status: "syncing" })
    .where(eq(channels.id, channelId));

  try {
    // Pull orders since last sync, or last 30 days if first sync
    const sinceDate =
      channel.lastSyncAt ||
      new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const shopifyOrders = await withRetry(
      () => shopifyAdapter.pullOrders(creds.accessToken, creds.shop, sinceDate),
      { maxRetries: 3 }
    );

    let created = 0;
    let skipped = 0;

    for (const so of shopifyOrders) {
      // Check if order already exists
      const existing = await db.query.orders.findFirst({
        where: (o, { eq: e, and: a }) =>
          a(
            e(o.tenantId, tenantId),
            e(o.channelOrderId, so.channelOrderId)
          ),
      });

      if (existing) {
        skipped++;
        continue;
      }

      // Map Shopify status to our status enum
      const statusMap: Record<string, string> = {
        pending: "pending",
        confirmed: "confirmed",
        processing: "processing",
        delivered: "delivered",
        cancelled: "cancelled",
        returned: "returned",
      };

      const [newOrder] = await db
        .insert(orders)
        .values({
          tenantId,
          channelId,
          channelOrderId: so.channelOrderId,
          channel: "shopify",
          orderNumber: `SHP-${so.orderNumber}`,
          status: (statusMap[so.status] || "pending") as
            | "pending"
            | "confirmed"
            | "processing"
            | "ready_to_ship"
            | "shipped"
            | "in_transit"
            | "out_for_delivery"
            | "delivered"
            | "cancelled"
            | "returned"
            | "rto",
          customerName: so.customerName,
          customerEmail: so.customerEmail || null,
          customerPhone: so.customerPhone || null,
          shippingAddress: so.shippingAddress?.address || null,
          shippingCity: so.shippingAddress?.city || null,
          shippingState: so.shippingAddress?.state || null,
          shippingPincode: so.shippingAddress?.pincode || null,
          shippingCountry: so.shippingAddress?.country || "IN",
          subtotal: String(so.subtotal),
          shippingCharge: String(so.shippingCharge),
          totalAmount: String(so.totalAmount),
          paymentStatus:
            so.paymentStatus === "paid" ? "paid" : "pending",
          paymentMethod:
            so.paymentMethod === "Cash on Delivery (COD)"
              ? "cod"
              : "prepaid",
          isCod: so.paymentMethod === "Cash on Delivery (COD)",
          orderedAt: so.orderedAt,
        })
        .returning();

      // Insert line items
      if (newOrder && so.lineItems) {
        for (const li of so.lineItems) {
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

      created++;
    }

    // Update channel
    await db
      .update(channels)
      .set({
        status: "connected",
        lastSyncAt: new Date(),
        lastError: null,
      })
      .where(eq(channels.id, channelId));

    return { created, skipped, total: shopifyOrders.length };
  } catch (error) {
    await db
      .update(channels)
      .set({
        status: "error",
        lastError:
          error instanceof Error ? error.message : "Unknown error",
      })
      .where(eq(channels.id, channelId));
    throw error;
  }
}

/**
 * Push inventory levels from our system to Shopify.
 * For each product with a Shopify SKU mapping, push the current stock level.
 */
export async function pushInventoryToShopify(
  channelId: string,
  tenantId: string
) {
  const db = getDb();

  const channel = await db.query.channels.findFirst({
    where: (ch, { eq: e, and: a }) =>
      a(e(ch.id, channelId), e(ch.tenantId, tenantId)),
  });

  if (!channel?.credentials) throw new Error("Channel not found");

  const creds = decryptCredentials(channel.credentials!) as { accessToken: string; shop: string };

  // Get all products with Shopify mappings that have inventory
  const mappings = await db
    .select({
      sku: skuMappings.channelSku,
      productId: skuMappings.productId,
    })
    .from(skuMappings)
    .where(
      and(
        eq(skuMappings.tenantId, tenantId),
        eq(skuMappings.channel, "shopify")
      )
    );

  let pushed = 0;
  let errors = 0;

  for (const mapping of mappings) {
    if (!mapping.sku) continue;

    // Get total inventory across all warehouses
    const inv = await db.query.inventory.findFirst({
      where: (i, { eq: e, and: a }) =>
        a(e(i.tenantId, tenantId), e(i.productId, mapping.productId)),
    });

    const quantity = inv ? inv.quantity - inv.reservedQuantity : 0;

    try {
      await withRetry(
        () =>
          shopifyAdapter.pushInventory(
            creds.accessToken,
            creds.shop,
            mapping.sku,
            quantity
          ),
        { maxRetries: 3 }
      );
      pushed++;
    } catch {
      errors++;
    }
  }

  return { pushed, errors };
}
