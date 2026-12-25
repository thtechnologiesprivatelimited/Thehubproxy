import { getDb } from "./db";
import { channels, products, skuMappings, syncLogs, productChannelStatus } from "@repo/db/schema";
import { eq } from "drizzle-orm";
import { decryptCredentials } from "./encryption";
import { withRetry } from "./retry";
import type { ChannelAdapter } from "../integrations/_base/channel-adapter";

type ChannelRecord = typeof channels.$inferSelect;

// Resolve adapter + credentials for a channel
async function getChannelContext(channel: ChannelRecord) {
  const creds = decryptCredentials(channel.credentials as Record<string, string>);

  // Demo channels route to the mock adapter regardless of type
  const { mockAdapter, isDemoCredentials } = await import("../integrations/_mock/adapter");
  if (isDemoCredentials(creds)) {
    return { adapter: mockAdapter, accessToken: "demo", domain: "" };
  }

  let adapter: ChannelAdapter;
  let accessToken = "";
  let domain = "";

  switch (channel.type) {
    case "shopify": {
      const { shopifyAdapter } = await import("../integrations/shopify/adapter");
      adapter = shopifyAdapter;
      accessToken = creds.accessToken || "";
      domain = creds.shop || "";
      break;
    }
    case "amazon": {
      const { amazonAdapter } = await import("../integrations/amazon/adapter");
      adapter = amazonAdapter;
      const { refreshAmazonToken } = await import("./token-refresh");
      accessToken = await refreshAmazonToken(channel.id, creds);
      domain = creds.sellerId || "";
      break;
    }
    case "flipkart": {
      const { flipkartAdapter } = await import("../integrations/flipkart/adapter");
      adapter = flipkartAdapter;
      const { refreshFlipkartToken } = await import("./token-refresh");
      accessToken = await refreshFlipkartToken(channel.id, creds);
      domain = "";
      break;
    }
    case "meesho": {
      const { meeshoAdapter } = await import("../integrations/meesho/adapter");
      adapter = meeshoAdapter;
      accessToken = creds.apiToken || creds.accessToken || "";
      domain = "";
      break;
    }
    case "woocommerce": {
      const { wooCommerceAdapter } = await import("../integrations/woocommerce/adapter");
      adapter = wooCommerceAdapter;
      accessToken = `${creds.consumerKey || ""}:${creds.consumerSecret || ""}`;
      domain = creds.shopUrl || "";
      break;
    }
    case "ondc": {
      const { ondcAdapter } = await import("../integrations/ondc/adapter");
      adapter = ondcAdapter;
      accessToken = creds.signingKey || "";
      domain = "";
      break;
    }
    default:
      return null;
  }

  return { adapter, accessToken, domain };
}

// Get all connected channels for a tenant
async function getConnectedChannels(tenantId: string): Promise<ChannelRecord[]> {
  const db = getDb();
  return db.query.channels.findMany({
    where: (ch, { eq: e, and: a }) => a(e(ch.tenantId, tenantId), e(ch.status, "connected")),
  });
}

// Upsert product channel status
async function upsertChannelStatus(
  tenantId: string,
  productId: string,
  channelType: string,
  data: {
    status: "not_listed" | "pending_review" | "live" | "rejected" | "error" | "delisted";
    channelProductId?: string | null;
    lastError?: string | null;
    rejectionReason?: string | null;
  }
) {
  const db = getDb();
  const existing = await db.query.productChannelStatus.findFirst({
    where: (pcs, { eq: e, and: a }) =>
      a(e(pcs.productId, productId), e(pcs.channel, channelType), e(pcs.tenantId, tenantId)),
  });

  if (existing) {
    await db.update(productChannelStatus).set({
      status: data.status,
      channelProductId: data.channelProductId ?? existing.channelProductId,
      lastSyncAt: new Date(),
      lastError: data.lastError ?? null,
      rejectionReason: data.rejectionReason ?? existing.rejectionReason,
    }).where(eq(productChannelStatus.id, existing.id));
  } else {
    await db.insert(productChannelStatus).values({
      tenantId,
      productId,
      channel: channelType,
      status: data.status,
      channelProductId: data.channelProductId ?? undefined,
      lastSyncAt: new Date(),
      lastError: data.lastError ?? undefined,
      rejectionReason: data.rejectionReason ?? undefined,
    });
  }
}

// ===== PRODUCT SYNC =====

export async function pushProductToAllChannels(
  tenantId: string,
  productId: string,
  product: {
    name: string;
    sku: string;
    price: string;
    description?: string | null;
    images?: string[] | null;
    category?: string | null;
    weight?: string | null;
  }
) {
  const connectedChannels = await getConnectedChannels(tenantId);
  const db = getDb();
  const results: Array<{
    channel: string;
    success: boolean;
    error?: string;
    channelProductId?: string;
  }> = [];

  for (const channel of connectedChannels) {
    try {
      const ctx = await getChannelContext(channel);
      if (!ctx) continue;

      // Check if product already exists on this channel
      const mapping = await db.query.skuMappings.findFirst({
        where: (sm, { eq: e, and: a }) =>
          a(e(sm.productId, productId), e(sm.channel, channel.type)),
      });

      if (mapping?.channelProductId) {
        // Update existing product on channel
        await withRetry(
          () =>
            ctx.adapter.updateProduct(
              ctx.accessToken,
              ctx.domain,
              mapping.channelProductId!,
              {
                name: product.name,
                price: parseFloat(product.price),
                description: product.description || undefined,
                images: (product.images || []).filter((img: string) =>
                  img.startsWith("http")
                ),
              }
            ),
          { maxRetries: 2 }
        );

        // Log success for update
        await db.insert(syncLogs).values({
          tenantId, productId, channel: channel.type,
          action: "product_update", status: "success",
          channelProductId: mapping.channelProductId,
        }).catch(() => {});

        // Update channel status
        await upsertChannelStatus(tenantId, productId, channel.type, {
          status: "live", channelProductId: mapping.channelProductId, lastError: null,
        }).catch(() => {});

        results.push({ channel: channel.type, success: true });
      } else {
        // Create new product on channel
        const result = await withRetry(
          () =>
            ctx.adapter.pushProduct(ctx.accessToken, ctx.domain, {
              name: product.name,
              sku: product.sku,
              price: parseFloat(product.price),
              description: product.description || undefined,
              images: (product.images || []).filter((img: string) =>
                img.startsWith("http")
              ),
              category: product.category || undefined,
              weight: product.weight ? parseFloat(product.weight) : undefined,
            }),
          { maxRetries: 2 }
        );

        // Save SKU mapping
        await db
          .insert(skuMappings)
          .values({
            tenantId,
            productId,
            channel: channel.type,
            channelSku: product.sku,
            channelProductId: result.channelProductId,
          })
          .onConflictDoNothing();

        // Update the channel-specific ID on the product record
        const channelIdField: Record<string, string> = {
          shopify: "shopifyProductId",
          amazon: "amazonAsin",
          flipkart: "flipkartListingId",
          meesho: "meeshoProductId",
          woocommerce: "ondcItemId",
        };
        const field = channelIdField[channel.type];
        if (field) {
          await db
            .update(products)
            .set({ [field]: result.channelProductId })
            .where(eq(products.id, productId));
        }

        // Log success for push
        await db.insert(syncLogs).values({
          tenantId, productId, channel: channel.type,
          action: "product_push", status: "success",
          channelProductId: result.channelProductId,
        }).catch(() => {});

        // Update channel status
        await upsertChannelStatus(tenantId, productId, channel.type, {
          status: "live", channelProductId: result.channelProductId, lastError: null,
        }).catch(() => {});

        results.push({
          channel: channel.type,
          success: true,
          channelProductId: result.channelProductId,
        });
      }
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : "Failed";

      // Log failure
      await db.insert(syncLogs).values({
        tenantId, productId, channel: channel.type,
        action: "product_push", status: "failed",
        errorMessage,
      }).catch(() => {});

      // Update channel status to error
      await upsertChannelStatus(tenantId, productId, channel.type, {
        status: "error", lastError: errorMessage,
      }).catch(() => {});

      results.push({
        channel: channel.type,
        success: false,
        error: errorMessage,
      });
    }
  }

  return results;
}

export async function deleteProductFromAllChannels(
  tenantId: string,
  productId: string
) {
  const connectedChannels = await getConnectedChannels(tenantId);
  const db = getDb();

  for (const channel of connectedChannels) {
    try {
      const ctx = await getChannelContext(channel);
      if (!ctx) continue;

      const mapping = await db.query.skuMappings.findFirst({
        where: (sm, { eq: e, and: a }) =>
          a(e(sm.productId, productId), e(sm.channel, channel.type)),
      });

      if (mapping?.channelProductId) {
        await ctx.adapter
          .deleteProduct(ctx.accessToken, ctx.domain, mapping.channelProductId)
          .catch(() => {});
      }

      // Log success for delete
      await db.insert(syncLogs).values({
        tenantId, productId, channel: channel.type,
        action: "product_delete", status: "success",
        channelProductId: mapping?.channelProductId ?? undefined,
      }).catch(() => {});

      // Update channel status to delisted
      await upsertChannelStatus(tenantId, productId, channel.type, {
        status: "delisted", lastError: null,
      }).catch(() => {});
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : "Failed";

      // Log failure
      await db.insert(syncLogs).values({
        tenantId, productId, channel: channel.type,
        action: "product_delete", status: "failed",
        errorMessage,
      }).catch(() => {});
    }
  }
}

// ===== INVENTORY SYNC =====

export async function pushInventoryToAllChannels(
  tenantId: string,
  productId: string,
  sku: string,
  quantity: number
) {
  const connectedChannels = await getConnectedChannels(tenantId);
  const db = getDb();

  for (const channel of connectedChannels) {
    try {
      const ctx = await getChannelContext(channel);
      if (!ctx) continue;

      await withRetry(
        () => ctx.adapter.pushInventory(ctx.accessToken, ctx.domain, sku, quantity),
        { maxRetries: 2 }
      );

      // Log success
      await db.insert(syncLogs).values({
        tenantId, productId, channel: channel.type,
        action: "inventory_push", status: "success",
      }).catch(() => {});
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : "Failed";

      // Log failure
      await db.insert(syncLogs).values({
        tenantId, productId, channel: channel.type,
        action: "inventory_push", status: "failed",
        errorMessage,
      }).catch(() => {});
    }
  }
}

// ===== ORDER STATUS SYNC =====

export async function pushOrderStatusToChannel(
  tenantId: string,
  channelType: string,
  channelOrderId: string,
  status: string,
  trackingNumber?: string | null,
  courierName?: string | null
) {
  const db = getDb();
  const channel = await db.query.channels.findFirst({
    where: (ch, { eq: e, and: a }) =>
      a(
        e(ch.tenantId, tenantId),
        e(ch.type, channelType as typeof ch.type.enumValues[number]),
        e(ch.status, "connected")
      ),
  });

  if (!channel) return;

  try {
    const ctx = await getChannelContext(channel);
    if (!ctx) return;

    await withRetry(
      () =>
        ctx.adapter.pushOrderStatus(
          ctx.accessToken,
          ctx.domain,
          channelOrderId,
          status,
          trackingNumber || undefined,
          courierName || undefined
        ),
      { maxRetries: 2 }
    );

    // Log success
    await db.insert(syncLogs).values({
      tenantId, channel: channelType,
      action: "order_status_push", status: "success",
      orderId: channelOrderId,
    }).catch(() => {});
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : "Failed";

    // Log failure
    await db.insert(syncLogs).values({
      tenantId, channel: channelType,
      action: "order_status_push", status: "failed",
      orderId: channelOrderId,
      errorMessage,
    }).catch(() => {});
  }
}
