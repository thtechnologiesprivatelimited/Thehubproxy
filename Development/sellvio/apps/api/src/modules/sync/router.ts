import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { eq, and, desc, sql } from "drizzle-orm";
import { router, protectedProcedure } from "../../lib/trpc";
import { syncLogs, productChannelStatus } from "@repo/db/schema";
import { decryptCredentials } from "../../lib/encryption";

export const syncRouter = router({
  logs: protectedProcedure
    .input(
      z.object({
        page: z.number().min(1).default(1),
        pageSize: z.number().min(1).max(100).default(20),
        channel: z.string().optional(),
        status: z.enum(["success", "failed", "pending_review", "rejected"]).optional(),
        productId: z.string().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const { page, pageSize, channel, status, productId } = input;
      const offset = (page - 1) * pageSize;

      const conditions = [eq(syncLogs.tenantId, ctx.tenantId)];
      if (channel) {
        conditions.push(eq(syncLogs.channel, channel));
      }
      if (status) {
        conditions.push(eq(syncLogs.status, status));
      }
      if (productId) {
        conditions.push(eq(syncLogs.productId, productId));
      }

      const where = and(...conditions);

      const [data, countResult] = await Promise.all([
        ctx.db
          .select()
          .from(syncLogs)
          .where(where)
          .orderBy(desc(syncLogs.createdAt))
          .limit(pageSize)
          .offset(offset),
        ctx.db
          .select({ count: sql<number>`count(*)` })
          .from(syncLogs)
          .where(where),
      ]);

      const total = Number(countResult[0]?.count ?? 0);

      return {
        data,
        total,
        page,
        pageSize,
        totalPages: Math.ceil(total / pageSize),
      };
    }),

  productStatus: protectedProcedure
    .input(z.object({ productId: z.string() }))
    .query(async ({ ctx, input }) => {
      return ctx.db.query.productChannelStatus.findMany({
        where: (pcs, { eq: e, and: a }) =>
          a(e(pcs.productId, input.productId), e(pcs.tenantId, ctx.tenantId)),
      });
    }),

  /**
   * Re-run one failed sync.
   *
   * This used to return { success: false } and nothing else whenever the log
   * was not a product push — so a seller retrying a failed order sync got a
   * silent no-op and no reason for it. Only product listings can be replayed
   * from here: an order sync failure is fixed by the next poll, not by
   * re-sending something we never held.
   */
  retry: protectedProcedure
    .input(z.object({ syncLogId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const log = await ctx.db.query.syncLogs.findFirst({
        where: (sl, { eq: e, and: a }) =>
          a(e(sl.id, input.syncLogId), e(sl.tenantId, ctx.tenantId)),
      });
      if (!log) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Sync log not found" });
      }

      if (!log.productId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: log.orderId
            ? "Order syncs cannot be replayed. The next scheduled poll re-reads this order from the channel — check the channel connection if it keeps failing."
            : "Nothing to retry: this entry is not a product listing push.",
        });
      }

      const product = await ctx.db.query.products.findFirst({
        where: (p, { eq: e }) => e(p.id, log.productId!),
      });
      if (!product) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "The product this sync belongs to has been deleted.",
        });
      }

      const { pushProductToAllChannels } = await import("../../lib/sync-engine");
      await pushProductToAllChannels(ctx.tenantId, product.id, product);
      return { success: true };
    }),

  checkMeeshoStatus: protectedProcedure
    .input(z.object({ productId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      // Find Meesho channel for this tenant
      const channel = await ctx.db.query.channels.findFirst({
        where: (ch, { eq: e, and: a }) =>
          a(
            e(ch.tenantId, ctx.tenantId),
            e(ch.type, "meesho"),
            e(ch.status, "connected")
          ),
      });
      if (!channel) return { status: "not_connected" as const };

      // Get the channel product ID from mapping
      const mapping = await ctx.db.query.productChannelStatus.findFirst({
        where: (pcs, { eq: e, and: a }) =>
          a(e(pcs.productId, input.productId), e(pcs.channel, "meesho")),
      });
      if (!mapping?.channelProductId) return { status: "not_listed" as const };

      const creds = decryptCredentials(
        channel.credentials as Record<string, string>
      );
      const { meeshoAdapter } = await import(
        "../../integrations/meesho/adapter"
      );
      const result = await meeshoAdapter.getCatalogStatus(
        creds.apiToken || creds.accessToken || "",
        mapping.channelProductId
      );

      // Update productChannelStatus based on result
      const statusMap = {
        pending: "pending_review",
        approved: "live",
        rejected: "rejected",
      } as const;
      await ctx.db
        .update(productChannelStatus)
        .set({
          status: statusMap[result.status] || "pending_review",
          rejectionReason: result.reason || null,
          lastSyncAt: new Date(),
        })
        .where(eq(productChannelStatus.id, mapping.id));

      return result;
    }),
});
