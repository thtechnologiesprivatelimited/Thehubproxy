import { z } from "zod";
import { eq, and, desc, sql } from "drizzle-orm";
import { router, permissionProcedure } from "../../lib/trpc";
import { payments, paymentLineItems, orders } from "@repo/db/schema";

export const paymentsRouter = router({
  list: permissionProcedure("payments.view")
    .input(
      z.object({
        page: z.number().min(1).default(1),
        pageSize: z.number().min(1).max(100).default(20),
        status: z.string().optional(),
        channel: z.string().optional(),
        discrepancyType: z.string().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const { page, pageSize, status, channel, discrepancyType } = input;
      const offset = (page - 1) * pageSize;

      const conditions = [eq(payments.tenantId, ctx.tenantId)];
      if (status) {
        conditions.push(eq(payments.status, status as any));
      }
      if (channel) {
        conditions.push(eq(payments.channel, channel));
      }
      if (discrepancyType) {
        conditions.push(eq(payments.discrepancyType, discrepancyType as never));
      }

      const where = and(...conditions);

      const [data, countResult] = await Promise.all([
        ctx.db
          .select({
            id: payments.id,
            tenantId: payments.tenantId,
            orderId: payments.orderId,
            channel: payments.channel,
            expectedAmount: payments.expectedAmount,
            receivedAmount: payments.receivedAmount,
            discrepancy: payments.discrepancy,
            discrepancyType: payments.discrepancyType,
            discrepancyReasons: payments.discrepancyReasons,
            commissionCharged: payments.commissionCharged,
            commissionRate: payments.commissionRate,
            tdsDeducted: payments.tdsDeducted,
            shippingDeducted: payments.shippingDeducted,
            netPayable: payments.netPayable,
            transactionId: payments.transactionId,
            status: payments.status,
            settledAt: payments.settledAt,
            createdAt: payments.createdAt,
            orderNumber: orders.orderNumber,
          })
          .from(payments)
          .leftJoin(orders, eq(payments.orderId, orders.id))
          .where(where)
          .orderBy(desc(payments.createdAt))
          .limit(pageSize)
          .offset(offset),
        ctx.db
          .select({ count: sql<number>`count(*)` })
          .from(payments)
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

  stats: permissionProcedure("payments.view").query(async ({ ctx }) => {
    const [aggregateResult, pendingCount, matchedCount, discrepancyCount, settledCount] =
      await Promise.all([
        ctx.db
          .select({
            totalExpected: sql<number>`coalesce(sum(${payments.expectedAmount}::numeric), 0)`,
            totalReceived: sql<number>`coalesce(sum(${payments.receivedAmount}::numeric), 0)`,
            totalDiscrepancy: sql<number>`coalesce(sum(${payments.discrepancy}::numeric), 0)`,
          })
          .from(payments)
          .where(eq(payments.tenantId, ctx.tenantId)),
        ctx.db
          .select({ count: sql<number>`count(*)` })
          .from(payments)
          .where(
            and(
              eq(payments.tenantId, ctx.tenantId),
              eq(payments.status, "pending")
            )
          ),
        ctx.db
          .select({ count: sql<number>`count(*)` })
          .from(payments)
          .where(
            and(
              eq(payments.tenantId, ctx.tenantId),
              eq(payments.status, "matched")
            )
          ),
        ctx.db
          .select({ count: sql<number>`count(*)` })
          .from(payments)
          .where(
            and(
              eq(payments.tenantId, ctx.tenantId),
              eq(payments.status, "discrepancy")
            )
          ),
        ctx.db
          .select({ count: sql<number>`count(*)` })
          .from(payments)
          .where(
            and(
              eq(payments.tenantId, ctx.tenantId),
              eq(payments.status, "settled")
            )
          ),
      ]);

    return {
      totalExpected: Number(aggregateResult[0]?.totalExpected ?? 0),
      totalReceived: Number(aggregateResult[0]?.totalReceived ?? 0),
      totalDiscrepancy: Number(aggregateResult[0]?.totalDiscrepancy ?? 0),
      countByStatus: {
        pending: Number(pendingCount[0]?.count ?? 0),
        matched: Number(matchedCount[0]?.count ?? 0),
        discrepancy: Number(discrepancyCount[0]?.count ?? 0),
        settled: Number(settledCount[0]?.count ?? 0),
      },
    };
  }),

  /** Itemised fee breakdown for one payment. */
  lineItems: permissionProcedure("payments.view")
    .input(z.object({ paymentId: z.string() }))
    .query(async ({ ctx, input }) => {
      const rows = await ctx.db
        .select({
          id: paymentLineItems.id,
          kind: paymentLineItems.kind,
          label: paymentLineItems.label,
          amount: paymentLineItems.amount,
          isExpected: paymentLineItems.isExpected,
          source: paymentLineItems.source,
        })
        .from(paymentLineItems)
        .where(
          and(
            eq(paymentLineItems.tenantId, ctx.tenantId),
            eq(paymentLineItems.paymentId, input.paymentId)
          )
        )
        .orderBy(desc(paymentLineItems.amount));

      return { items: rows };
    }),

  /**
   * Import a marketplace settlement report.
   *
   * The seller uploads the report their marketplace already produces, so this
   * needs no extra API permission from Amazon, Flipkart or Meesho — which
   * means it works for every channel on day one.
   */
  importSettlement: permissionProcedure("payments.view")
    .input(
      z.object({
        channel: z.string().min(1),
        csvData: z.string().min(1),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { importSettlement } = await import("./import");
      try {
        return await importSettlement(
          ctx.db,
          ctx.tenantId,
          input.channel.toLowerCase(),
          input.csvData
        );
      } catch (err) {
        throw new Error(
          err instanceof Error ? err.message : "Could not read this settlement file"
        );
      }
    }),

  /**
   * Re-run classification over every open discrepancy.
   *
   * Useful after importing returns or after new status events arrive: an order
   * classified as "return not received" becomes explained the moment the
   * return is recorded, and this is what notices.
   */
  reclassify: permissionProcedure("payments.view").mutation(async ({ ctx }) => {
    const { reclassifyAll } = await import("./classify");
    const byType = await reclassifyAll(ctx.db, ctx.tenantId);
    const total = Object.values(byType).reduce((t, n) => t + n, 0);
    return { total, byType };
  }),

  /** Seller disagrees with our reading — their call outranks the classifier. */
  setDiscrepancyType: permissionProcedure("payments.view")
    .input(
      z.object({
        paymentId: z.string(),
        type: z.enum([
          "return_not_received",
          "unauthorized_deduction",
          "order_status_conflict",
          "payment_amount_mismatch",
          "unclassified",
        ]),
        note: z.string().max(500).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await ctx.db
        .update(payments)
        .set({
          discrepancyType: input.type,
          discrepancyReasons: input.note ?? "Set manually by the seller.",
          classifiedAt: new Date(),
          classificationSource: "seller",
        })
        .where(
          and(
            eq(payments.tenantId, ctx.tenantId),
            eq(payments.id, input.paymentId)
          )
        );
      return { ok: true };
    }),
});
