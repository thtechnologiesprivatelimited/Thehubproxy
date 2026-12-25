import { z } from "zod";
import { eq, and, desc, sql } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { router, protectedProcedure, permissionProcedure } from "../../lib/trpc";
import { channels } from "@repo/db/schema";
import { logActivity } from "../../lib/audit";
import {
  syncShopifyProducts,
  syncShopifyOrders,
  pushInventoryToShopify,
} from "../../integrations/shopify/sync";
import { decryptCredentials, encryptCredentials } from "../../lib/encryption";
import { mockAdapter, isDemoCredentials } from "../../integrations/_mock/adapter";
import { withRetry } from "../../lib/retry";
import { products, skuMappings } from "@repo/db/schema";
import type { ChannelAdapter } from "../../integrations/_base/channel-adapter";

/** Resolve a fresh access token for a channel, auto-refreshing if needed */
async function getFreshToken(
  channelId: string,
  channelType: string,
  creds: Record<string, string>
): Promise<string> {
  if (isDemoCredentials(creds)) return "demo";
  switch (channelType) {
    case "amazon": {
      const { refreshAmazonToken } = await import("../../lib/token-refresh");
      return refreshAmazonToken(channelId, creds);
    }
    case "flipkart": {
      const { refreshFlipkartToken } = await import("../../lib/token-refresh");
      return refreshFlipkartToken(channelId, creds);
    }
    default:
      return creds.accessToken || creds.apiToken || creds.apiKey || "";
  }
}

/** Resolve the adapter instance for a given channel type */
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

export const channelsRouter = router({
  list: protectedProcedure.query(async ({ ctx }) => {
    // Explicit columns: select() also shipped the encrypted credentials blob to
    // the browser, which the client never needs.
    return ctx.db
      .select({
        id: channels.id,
        type: channels.type,
        name: channels.name,
        status: channels.status,
        isActive: channels.isActive,
        storeUrl: channels.storeUrl,
        lastSyncAt: channels.lastSyncAt,
        lastError: channels.lastError,
        // Needed by the ops panel: the dispatch window the seller set, and
        // which seller account this row is, so two Amazon accounts are
        // distinguishable instead of looking like duplicates.
        slaHours: channels.slaHours,
        externalAccountId: channels.externalAccountId,
        createdAt: channels.createdAt,
      })
      .from(channels)
      .where(eq(channels.tenantId, ctx.tenantId))
      .orderBy(desc(channels.createdAt));
  }),

  getById: protectedProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      const result = await ctx.db
        .select()
        .from(channels)
        .where(
          and(eq(channels.id, input.id), eq(channels.tenantId, ctx.tenantId))
        );
      return result[0] ?? null;
    }),

  create: permissionProcedure("channels.manage")
    .input(
      z.object({
        type: z.enum([
          "shopify",
          "amazon",
          "flipkart",
          "meesho",
          "ondc",
          "myntra",
          "ajio",
          "nykaa",
          "woocommerce",
          "custom",
        ]),
        name: z.string().min(1),
        credentials: z.record(z.string(), z.string()).optional(),
        settings: z.record(z.string(), z.unknown()).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // Every other path encrypts before writing; this one spread the input
      // straight into the row, so anything connected through it would have
      // stored marketplace credentials in plaintext.
      const result = await ctx.db
        .insert(channels)
        .values({
          tenantId: ctx.tenantId,
          ...input,
          credentials: input.credentials
            ? encryptCredentials(input.credentials)
            : null,
        })
        .returning();

      await logActivity(ctx.tenantId, ctx.userId, "User", "channel.connected", "channel", result[0]?.id, { type: input.type, name: input.name });

      return result[0];
    }),

  // Connect a simulated marketplace — no real credentials needed. The channel
  // gets `demo` credentials, which routes every sync/push to the mock adapter.
  connectDemo: permissionProcedure("channels.manage")
    .input(
      z.object({
        type: z.enum(["shopify", "amazon", "flipkart", "meesho", "ondc", "woocommerce"]),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const displayName =
        input.type === "ondc"
          ? "ONDC (Demo)"
          : input.type === "woocommerce"
            ? "WooCommerce (Demo)"
            : `${input.type.charAt(0).toUpperCase()}${input.type.slice(1)} (Demo)`;

      const existing = await ctx.db.query.channels.findFirst({
        where: (ch, { eq: e, and: a }) =>
          a(e(ch.tenantId, ctx.tenantId), e(ch.type, input.type)),
      });

      const values = {
        name: displayName,
        credentials: encryptCredentials({ demo: "true" }),
        status: "connected" as const,
        isActive: true,
        lastSyncAt: new Date(),
        lastError: null,
      };

      let channelId: string;
      if (existing) {
        await ctx.db.update(channels).set(values).where(eq(channels.id, existing.id));
        channelId = existing.id;
      } else {
        const [row] = await ctx.db
          .insert(channels)
          .values({ tenantId: ctx.tenantId, type: input.type, ...values })
          .returning({ id: channels.id });
        channelId = row!.id;
      }

      await logActivity(ctx.tenantId, ctx.userId, "User", "channel.connected", "channel", channelId, {
        type: input.type,
        demo: true,
      });

      return { id: channelId, demo: true };
    }),

  update: permissionProcedure("channels.manage")
    .input(
      z.object({
        id: z.string(),
        name: z.string().optional(),
        isActive: z.boolean().optional(),
        credentials: z.record(z.string(), z.string()).optional(),
        settings: z.record(z.string(), z.unknown()).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ...data } = input;
      const result = await ctx.db
        .update(channels)
        .set(data)
        .where(
          and(eq(channels.id, id), eq(channels.tenantId, ctx.tenantId))
        )
        .returning();
      return result[0];
    }),

  delete: permissionProcedure("channels.manage")
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db
        .delete(channels)
        .where(
          and(
            eq(channels.id, input.id),
            eq(channels.tenantId, ctx.tenantId)
          )
        );

      await logActivity(ctx.tenantId, ctx.userId, "User", "channel.disconnected", "channel", input.id);

      return { success: true };
    }),

  activeCount: protectedProcedure.query(async ({ ctx }) => {
    const result = await ctx.db
      .select({ count: sql<number>`count(*)` })
      .from(channels)
      .where(
        and(
          eq(channels.tenantId, ctx.tenantId),
          eq(channels.isActive, true)
        )
      );
    return Number(result[0]?.count ?? 0);
  }),

  syncProducts: protectedProcedure
    .input(z.object({ channelId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const channel = await ctx.db.query.channels.findFirst({
        where: (ch, { eq: e, and: a }) =>
          a(e(ch.id, input.channelId), e(ch.tenantId, ctx.tenantId)),
      });
      if (!channel)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Channel not found",
        });

      const creds = channel.credentials
        ? decryptCredentials(channel.credentials as Record<string, string>)
        : null;
      const isDemo = !!creds && isDemoCredentials(creds);

      // Shopify has its own full sync implementation with SKU mappings + inventory
      if (!isDemo && channel.type === "shopify") {
        return syncShopifyProducts(input.channelId, ctx.tenantId);
      }

      // Generic sync for other adapters (demo channels use the mock adapter)
      const adapter = isDemo ? mockAdapter : await getAdapter(channel.type);
      if (!adapter) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Sync not supported for this channel type",
        });
      }

      if (!creds) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Missing credentials" });
      }

      const accessToken = await getFreshToken(channel.id, channel.type, creds);
      if (!accessToken) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Missing credentials" });
      }
      const domain = creds.shop || creds.shopDomain || creds.sellerId || "";
      const channelProducts = await withRetry(
        () => adapter.pullProducts(accessToken, domain),
        { maxRetries: 3 }
      );

      let created = 0;
      let updated = 0;

      for (const cp of channelProducts) {
        const existing = await ctx.db.query.products.findFirst({
          where: (p, { eq: e, and: a }) =>
            a(e(p.sku, cp.sku), e(p.tenantId, ctx.tenantId)),
        });

        if (existing) {
          await ctx.db.update(products).set({
            name: cp.name,
            price: String(cp.price),
            description: cp.description || undefined,
            images: cp.images || [],
          }).where(eq(products.id, existing.id));
          updated++;
        } else {
          await ctx.db.insert(products).values({
            tenantId: ctx.tenantId,
            name: cp.name,
            sku: cp.sku || `${channel.type.toUpperCase()}-${cp.channelProductId}`,
            price: String(cp.price),
            description: cp.description || undefined,
            images: cp.images || [],
            isActive: true,
          });
          created++;
        }
      }

      return { created, updated, total: channelProducts.length };
    }),

  syncOrders: protectedProcedure
    .input(z.object({ channelId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const channel = await ctx.db.query.channels.findFirst({
        where: (ch, { eq: e, and: a }) =>
          a(e(ch.id, input.channelId), e(ch.tenantId, ctx.tenantId)),
      });
      if (!channel)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Channel not found",
        });

      const creds = channel.credentials
        ? decryptCredentials(channel.credentials as Record<string, string>)
        : null;
      const isDemo = !!creds && isDemoCredentials(creds);

      // Shopify has its own full sync implementation
      if (!isDemo && channel.type === "shopify") {
        return syncShopifyOrders(input.channelId, ctx.tenantId);
      }

      // Generic sync for other adapters (demo channels use the mock adapter)
      const adapter = isDemo ? mockAdapter : await getAdapter(channel.type);
      if (!adapter) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Sync not supported for this channel type",
        });
      }

      if (!creds) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Missing credentials" });
      }

      const accessToken = await getFreshToken(channel.id, channel.type, creds);
      if (!accessToken) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Missing credentials" });
      }
      const domain = creds.shop || creds.shopDomain || creds.sellerId || "";
      const sinceDate = channel.lastSyncAt || new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
      const { orders: ordersTable, orderItems: orderItemsTable } = await import("@repo/db/schema");

      const channelOrders = await withRetry(
        () => adapter.pullOrders(accessToken, domain, sinceDate),
        { maxRetries: 3 }
      );

      let created = 0;
      let skipped = 0;

      for (const co of channelOrders) {
        const existing = await ctx.db.query.orders.findFirst({
          where: (o, { eq: e, and: a }) =>
            a(e(o.tenantId, ctx.tenantId), e(o.channelOrderId, co.channelOrderId)),
        });

        if (existing) { skipped++; continue; }

        const statusMap: Record<string, string> = {
          pending: "pending", confirmed: "confirmed", processing: "processing",
          delivered: "delivered", cancelled: "cancelled", returned: "returned",
        };

        const [newOrder] = await ctx.db.insert(ordersTable).values({
          tenantId: ctx.tenantId,
          channelId: input.channelId,
          channelOrderId: co.channelOrderId,
          channel: channel.type,
          orderNumber: `${channel.type.toUpperCase().slice(0, 3)}-${co.orderNumber}`,
          status: (statusMap[co.status] || "pending") as any,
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
          paymentMethod: co.paymentMethod === "Cash on Delivery (COD)" ? "cod" : "prepaid",
          isCod: co.paymentMethod === "Cash on Delivery (COD)",
          orderedAt: co.orderedAt,
        }).returning();

        if (newOrder && co.lineItems) {
          for (const li of co.lineItems) {
            await ctx.db.insert(orderItemsTable).values({
              orderId: newOrder.id,
              name: li.name,
              sku: li.sku || "",
              quantity: li.quantity,
              unitPrice: String(li.unitPrice),
              totalPrice: String(li.totalPrice),
            });
          }
        }

        // Score COD orders on arrival. Shopify and ONDC already do this on
        // their webhooks; without it here, orders pulled from Amazon, Flipkart
        // and Meesho were never risk-checked at all.
        if (newOrder && co.paymentMethod === "Cash on Delivery (COD)") {
          const { runCodFraudCheck } = await import("../cod/service");
          await runCodFraudCheck(newOrder.id, ctx.tenantId).catch(() => {});
        }

        created++;
      }

      // Update channel lastSyncAt
      await ctx.db.update(channels).set({ lastSyncAt: new Date(), lastError: null }).where(eq(channels.id, input.channelId));

      return { created, skipped, total: channelOrders.length };
    }),

  pushInventory: protectedProcedure
    .input(z.object({ channelId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const channel = await ctx.db.query.channels.findFirst({
        where: (ch, { eq: e, and: a }) =>
          a(e(ch.id, input.channelId), e(ch.tenantId, ctx.tenantId)),
      });
      if (!channel)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Channel not found",
        });

      const creds = channel.credentials
        ? decryptCredentials(channel.credentials as Record<string, string>)
        : null;
      const isDemo = !!creds && isDemoCredentials(creds);

      // Shopify has its own full push implementation with SKU mappings
      if (!isDemo && channel.type === "shopify") {
        return pushInventoryToShopify(input.channelId, ctx.tenantId);
      }

      // Generic push for other adapters (demo channels use the mock adapter)
      const adapter = isDemo ? mockAdapter : await getAdapter(channel.type);
      if (!adapter) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Push not supported for this channel type",
        });
      }

      if (!creds) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Missing credentials" });
      }

      const accessToken = await getFreshToken(channel.id, channel.type, creds);
      if (!accessToken) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Missing credentials" });
      }
      const domain = creds.shop || creds.shopDomain || creds.sellerId || "";

      // Get all products with SKU mappings for this channel
      const mappings = await ctx.db
        .select({ sku: skuMappings.channelSku, productId: skuMappings.productId })
        .from(skuMappings)
        .where(and(eq(skuMappings.tenantId, ctx.tenantId), eq(skuMappings.channel, channel.type)));

      let pushed = 0;
      let errors = 0;

      for (const mapping of mappings) {
        if (!mapping.sku) continue;

        const inv = await ctx.db.query.inventory.findFirst({
          where: (i, { eq: e, and: a }) =>
            a(e(i.tenantId, ctx.tenantId), e(i.productId, mapping.productId)),
        });

        const quantity = inv ? inv.quantity - inv.reservedQuantity : 0;

        try {
          await withRetry(
            () => adapter.pushInventory(accessToken, domain, mapping.sku!, quantity),
            { maxRetries: 3 }
          );
          pushed++;
        } catch {
          errors++;
        }
      }

      return { pushed, errors };
    }),

  /**
   * When the sweep last ran, and what it did.
   *
   * The sweep stopping was invisible for a day and a half: channels still read
   * "connected", and the two obvious signals — last_sync_at and sync_logs —
   * stay frozen anyway whenever every channel is skipped, so neither
   * distinguishes "not running" from "ran and had nothing to do". This reports
   * the run itself.
   */
  sweepStatus: protectedProcedure.query(async () => {
    const { getLastSweep, isSweepRunning } = await import("../../lib/scheduler");
    return { last: getLastSweep(), running: isSweepRunning() };
  }),

  healthCheck: protectedProcedure.query(async ({ ctx }) => {
    const connectedChannels = await ctx.db
      .select()
      .from(channels)
      .where(
        and(
          eq(channels.tenantId, ctx.tenantId),
          eq(channels.status, "connected")
        )
      );

    const results: Array<{
      channelId: string;
      type: string;
      status: "healthy" | "error";
      error?: string;
    }> = [];

    for (const channel of connectedChannels) {
      try {
        const creds = channel.credentials
          ? (decryptCredentials(channel.credentials) as Record<string, string>)
          : null;

        if (!creds) {
          throw new Error("No credentials configured");
        }

        switch (channel.type) {
          case "shopify": {
            const shop = (creds.shop || "").replace(/^https?:\/\//, "").replace(/\/$/, "");
            const res = await withRetry(
              () =>
                fetch(
                  `https://${shop}/admin/api/2024-01/shop.json`,
                  {
                    headers: {
                      "X-Shopify-Access-Token": creds.accessToken || "",
                    },
                  }
                ),
              { maxRetries: 2, delayMs: 500 }
            );
            if (!res.ok) {
              throw new Error(`Shopify API returned ${res.status}`);
            }
            break;
          }
          case "amazon": {
            const { refreshAmazonToken } = await import("../../lib/token-refresh");
            await refreshAmazonToken(channel.id, creds);
            break;
          }
          case "flipkart": {
            const { refreshFlipkartToken } = await import("../../lib/token-refresh");
            await refreshFlipkartToken(channel.id, creds);
            break;
          }
          case "meesho": {
            if (!creds.accessToken && !creds.apiKey) {
              throw new Error("Meesho credentials missing");
            }
            break;
          }
          default:
            // For other channel types, just verify credentials exist
            break;
        }

        // Connection is healthy -- update lastSyncAt
        await ctx.db
          .update(channels)
          .set({ lastSyncAt: new Date(), lastError: null })
          .where(eq(channels.id, channel.id));

        results.push({
          channelId: channel.id,
          type: channel.type,
          status: "healthy",
        });
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : "Unknown error";

        // Mark channel as error
        await ctx.db
          .update(channels)
          .set({ status: "error", lastError: errorMessage })
          .where(eq(channels.id, channel.id));

        results.push({
          channelId: channel.id,
          type: channel.type,
          status: "error",
          error: errorMessage,
        });
      }
    }

    return results;
  }),

  missedOrders: protectedProcedure.query(async ({ ctx }) => {
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);

    // Find connected channels where lastSyncAt is older than 1 hour or null
    const staleChannels = await ctx.db
      .select()
      .from(channels)
      .where(
        and(
          eq(channels.tenantId, ctx.tenantId),
          eq(channels.status, "connected"),
          sql`(${channels.lastSyncAt} < ${oneHourAgo} OR ${channels.lastSyncAt} IS NULL)`
        )
      );

    return staleChannels.map((channel) => {
      const lastSync = channel.lastSyncAt
        ? new Date(channel.lastSyncAt)
        : null;
      const gapMs = lastSync
        ? Date.now() - lastSync.getTime()
        : null;
      const gapMinutes = gapMs ? Math.round(gapMs / 60000) : null;

      return {
        channelId: channel.id,
        type: channel.type,
        name: channel.name,
        lastSyncAt: channel.lastSyncAt,
        gapMinutes,
        needsResync: true,
      };
    });
  }),

  /**
   * The webhook URL a push-based marketplace should deliver to.
   *
   * The token is minted on first request and never changes, because it is
   * configured on the marketplace's side — rotating it silently would stop
   * their orders arriving with nothing to explain why.
   */
  webhookUrl: permissionProcedure("channels.manage")
    .input(z.object({ channelId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const channel = await ctx.db.query.channels.findFirst({
        where: (ch, { eq: e, and: a }) =>
          a(e(ch.id, input.channelId), e(ch.tenantId, ctx.tenantId)),
      });
      if (!channel) throw new Error("Channel not found");

      let token = channel.webhookToken;
      if (!token) {
        const crypto = await import("crypto");
        token = crypto.randomBytes(24).toString("base64url");
        await ctx.db
          .update(channels)
          .set({ webhookToken: token })
          .where(eq(channels.id, channel.id));
      }

      const base = process.env.BETTER_AUTH_URL || "";
      return { url: `${base}/webhooks/c/${token}`, token };
    }),

  /**
   * How this channel's orders are accepted.
   *
   *   auto       confirm on arrival
   *   inventory  confirm only what stock can cover, hold the rest
   *   manual     hold everything for the seller
   *
   * Held orders sit as "unverified" and release themselves when the channel
   * confirms — the seller is never asked to resolve something they have no
   * information about.
   */
  setAcceptMode: permissionProcedure("channels.manage")
    .input(
      z.object({
        channelId: z.string(),
        mode: z.enum(["auto", "inventory", "manual"]),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await ctx.db
        .update(channels)
        .set({ acceptMode: input.mode })
        .where(
          and(
            eq(channels.id, input.channelId),
            eq(channels.tenantId, ctx.tenantId)
          )
        );
      return { ok: true, mode: input.mode };
    }),

  /**
   * The seller's own dispatch window for this channel, in hours.
   *
   * Sellvio cannot know their real SLA — it varies by fulfilment type,
   * category and seller tier — so this is their figure to set, not a rule we
   * invented on their behalf.
   */
  setSlaHours: permissionProcedure("channels.manage")
    .input(
      z.object({
        channelId: z.string(),
        hours: z.number().int().min(1).max(720),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await ctx.db
        .update(channels)
        .set({ slaHours: input.hours })
        .where(
          and(
            eq(channels.id, input.channelId),
            eq(channels.tenantId, ctx.tenantId)
          )
        );
      return { ok: true, hours: input.hours };
    }),
});
