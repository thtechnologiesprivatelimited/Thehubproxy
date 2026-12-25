import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { eq, and, desc, sql, gte } from "drizzle-orm";
import { router, permissionProcedure } from "../../lib/trpc";
import { returns, orders } from "@repo/db/schema";

export const returnsRouter = router({
  list: permissionProcedure("returns.view")
    .input(
      z.object({
        page: z.number().min(1).default(1),
        pageSize: z.number().min(1).max(100).default(20),
        status: z.string().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const { page, pageSize, status } = input;
      const offset = (page - 1) * pageSize;

      const conditions = [eq(returns.tenantId, ctx.tenantId)];
      if (status) {
        conditions.push(eq(returns.status, status as any));
      }

      const where = and(...conditions);

      const [data, countResult] = await Promise.all([
        ctx.db
          .select({
            id: returns.id,
            tenantId: returns.tenantId,
            orderId: returns.orderId,
            channel: returns.channel,
            channelReturnId: returns.channelReturnId,
            reason: returns.reason,
            reasonDetail: returns.reasonDetail,
            status: returns.status,
            customerPhotos: returns.customerPhotos,
            sellerResponse: returns.sellerResponse,
            refundAmount: returns.refundAmount,
            restockable: returns.restockable,
            restockedAt: returns.restockedAt,
            restockCondition: returns.restockCondition,
            trackingNumber: returns.trackingNumber,
            createdAt: returns.createdAt,
            updatedAt: returns.updatedAt,
            orderNumber: orders.orderNumber,
          })
          .from(returns)
          .leftJoin(orders, eq(returns.orderId, orders.id))
          .where(where)
          .orderBy(desc(returns.createdAt))
          .limit(pageSize)
          .offset(offset),
        ctx.db
          .select({ count: sql<number>`count(*)` })
          .from(returns)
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

  getById: permissionProcedure("returns.view")
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      const [returnRecord] = await ctx.db
        .select()
        .from(returns)
        .where(
          and(eq(returns.id, input.id), eq(returns.tenantId, ctx.tenantId))
        );

      return returnRecord ?? null;
    }),

  updateStatus: permissionProcedure("returns.manage")
    .input(
      z.object({
        id: z.string(),
        status: z.enum([
          "requested",
          "approved",
          "rejected",
          "pickup_scheduled",
          "picked_up",
          "received",
          "inspected",
          "refund_initiated",
          "refund_completed",
          "closed",
        ]),
        sellerResponse: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const result = await ctx.db
        .update(returns)
        .set({
          status: input.status,
          ...(input.sellerResponse
            ? { sellerResponse: input.sellerResponse }
            : {}),
        })
        .where(
          and(eq(returns.id, input.id), eq(returns.tenantId, ctx.tenantId))
        )
        .returning();

      return result[0];
    }),

  /**
   * Put a return's goods back into stock.
   *
   * Deliberately a seller action rather than an automatic one at "received":
   * whether a returned item is resellable is decided when someone opens the
   * parcel. Restocking on arrival would put damaged goods back on sale and
   * turn a return into an oversell.
   */
  restock: permissionProcedure("returns.manage")
    .input(
      z.object({
        id: z.string(),
        condition: z.enum(["good", "bad"]).default("good"),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const ret = await ctx.db.query.returns.findFirst({
        where: (r, { eq: e, and: a }) =>
          a(e(r.id, input.id), e(r.tenantId, ctx.tenantId)),
      });

      if (!ret) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Return not found" });
      }

      if (ret.restockedAt) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Already put back on ${ret.restockedAt.toLocaleDateString("en-IN")}. Adjust stock from Inventory if that was wrong.`,
        });
      }

      // Nothing to put back until the parcel is physically here.
      const GOODS_BACK = new Set([
        "received",
        "inspected",
        "refund_initiated",
        "refund_completed",
        "closed",
      ]);
      if (!GOODS_BACK.has(ret.status)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Mark the return as received first — stock cannot come back before the parcel does.",
        });
      }

      const { restockInventory } = await import("../../lib/inventory-ops");
      const result = await restockInventory(
        ctx.tenantId,
        ret.orderId,
        input.condition,
        ret.id
      );

      await ctx.db
        .update(returns)
        .set({ restockedAt: new Date(), restockCondition: input.condition })
        .where(eq(returns.id, ret.id));

      return result;
    }),

  /**
   * Returns where the marketplace took the money and the goods never came back.
   *
   * A refund is deducted from settlement the moment the buyer raises a return.
   * If the parcel is then lost, never sent, or comes back as a brick, that
   * deduction stands unless the seller claims it — and marketplaces do not
   * remind anyone. Nothing here tracked the gap, so the loss was invisible:
   * the money left the settlement, the stock never returned, and the two facts
   * lived on different screens.
   *
   * This reports; it does not file. Claims go through each marketplace's own
   * portal and carry their own deadlines.
   */
  reconciliation: permissionProcedure("returns.view")
    .input(
      z.object({
        days: z.number().int().min(1).max(365).default(90),
      })
    )
    .query(async ({ ctx, input }) => {
      // Correlated subqueries against payment_line_items and capture_videos —
      // referenced by table name, so no schema import is needed here.
      const since = new Date(Date.now() - input.days * 86_400_000);

      const rows = await ctx.db
        .select({
          id: returns.id,
          orderId: returns.orderId,
          channel: returns.channel,
          reason: returns.reason,
          status: returns.status,
          createdAt: returns.createdAt,
          restockedAt: returns.restockedAt,
          orderNumber: orders.orderNumber,
          orderTotal: orders.totalAmount,
          refunded: sql<string>`COALESCE((
            SELECT SUM(ABS(pli.amount)) FROM payment_line_items pli
            WHERE pli.order_id = ${returns.orderId} AND pli.kind = 'refund'
          ), 0)`,
          reimbursed: sql<string>`COALESCE((
            SELECT SUM(ABS(pli.amount)) FROM payment_line_items pli
            WHERE pli.order_id = ${returns.orderId} AND pli.kind = 'reimbursement'
          ), 0)`,
          evidenceCount: sql<number>`(
            SELECT COUNT(*) FROM capture_videos cv
            WHERE cv.order_id = ${returns.orderId}
          )`,
        })
        .from(returns)
        .innerJoin(orders, eq(returns.orderId, orders.id))
        .where(
          and(
            eq(returns.tenantId, ctx.tenantId),
            gte(returns.createdAt, since)
          )
        )
        .orderBy(desc(returns.createdAt));

      const enriched = rows.map((r) => {
        const refunded = Number(r.refunded ?? 0);
        const reimbursed = Number(r.reimbursed ?? 0);
        const goodsBack = r.restockedAt !== null;
        const ageDays = Math.floor(
          (Date.now() - new Date(r.createdAt).getTime()) / 86_400_000
        );

        // Only a gap once the money has actually left and enough time has
        // passed for a genuine return to have arrived. Flagging it on day one
        // would call every open return a loss.
        const claimable =
          refunded > 0 && !goodsBack && reimbursed <= 0 && ageDays >= 14;

        return {
          ...r,
          refunded,
          reimbursed,
          goodsBack,
          ageDays,
          exposure: claimable ? refunded : 0,
          claimable,
          evidenceCount: Number(r.evidenceCount ?? 0),
        };
      });

      const claimable = enriched.filter((r) => r.claimable);

      return {
        rows: enriched,
        claimable,
        exposure: claimable.reduce((s, r) => s + r.exposure, 0),
        // Returns still inside the waiting period, so the seller knows the
        // number above is not the whole picture yet.
        pending: enriched.filter(
          (r) => r.refunded > 0 && !r.goodsBack && r.reimbursed <= 0 && r.ageDays < 14
        ).length,
      };
    }),

  stats: permissionProcedure("returns.view").query(async ({ ctx }) => {
    const [requestedResult, approvedResult, receivedResult, refundCompletedResult] =
      await Promise.all([
        ctx.db
          .select({ count: sql<number>`count(*)` })
          .from(returns)
          .where(
            and(
              eq(returns.tenantId, ctx.tenantId),
              eq(returns.status, "requested")
            )
          ),
        ctx.db
          .select({ count: sql<number>`count(*)` })
          .from(returns)
          .where(
            and(
              eq(returns.tenantId, ctx.tenantId),
              eq(returns.status, "approved")
            )
          ),
        ctx.db
          .select({ count: sql<number>`count(*)` })
          .from(returns)
          .where(
            and(
              eq(returns.tenantId, ctx.tenantId),
              eq(returns.status, "received")
            )
          ),
        ctx.db
          .select({ count: sql<number>`count(*)` })
          .from(returns)
          .where(
            and(
              eq(returns.tenantId, ctx.tenantId),
              eq(returns.status, "refund_completed")
            )
          ),
      ]);

    return {
      requested: Number(requestedResult[0]?.count ?? 0),
      approved: Number(approvedResult[0]?.count ?? 0),
      received: Number(receivedResult[0]?.count ?? 0),
      refundCompleted: Number(refundCompletedResult[0]?.count ?? 0),
    };
  }),
});
