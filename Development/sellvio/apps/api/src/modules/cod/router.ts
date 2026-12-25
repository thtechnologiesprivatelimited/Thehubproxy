import { z } from "zod";
import { eq, and, desc, sql } from "drizzle-orm";
import { router, permissionProcedure } from "../../lib/trpc";
import { codFraudChecks, ndrRecords, orders } from "@repo/db/schema";
import { runCodFraudCheck } from "./service";

export const codRouter = router({
  // Run fraud check on a COD order
  checkOrder: permissionProcedure("orders.view")
    .input(z.object({ orderId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      return runCodFraudCheck(input.orderId, ctx.tenantId);
    }),

  // List COD fraud checks
  fraudChecks: permissionProcedure("orders.view")
    .input(
      z.object({
        page: z.number().min(1).default(1),
        pageSize: z.number().min(1).max(100).default(20),
        riskLevel: z.enum(["low", "medium", "high"]).optional(),
        pendingReview: z.boolean().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const { page, pageSize, riskLevel, pendingReview } = input;
      const offset = (page - 1) * pageSize;

      const conditions = [eq(codFraudChecks.tenantId, ctx.tenantId)];
      if (riskLevel) conditions.push(eq(codFraudChecks.riskLevel, riskLevel));
      // Outstanding means no decision has been recorded — the old flag was
      // an approve/reject that no longer exists.
      if (pendingReview)
        conditions.push(sql`${codFraudChecks.sellerAction} IS NULL`);

      const where = and(...conditions);

      const [data, countResult] = await Promise.all([
        ctx.db
          .select({
            check: codFraudChecks,
            orderNumber: orders.orderNumber,
            customerName: orders.customerName,
            totalAmount: orders.totalAmount,
            // The page needs to know which kind of order this is: a seller can
            // cancel their own store's order, but not a marketplace one.
            orderChannel: orders.channel,
            orderStatus: orders.status,
          })
          .from(codFraudChecks)
          .innerJoin(orders, eq(codFraudChecks.orderId, orders.id))
          .where(where)
          .orderBy(desc(codFraudChecks.createdAt))
          .limit(pageSize)
          .offset(offset),
        ctx.db
          .select({ count: sql<number>`count(*)` })
          .from(codFraudChecks)
          .where(where),
      ]);

      return {
        data,
        total: Number(countResult[0]?.count ?? 0),
        page,
        pageSize,
        totalPages: Math.ceil(Number(countResult[0]?.count ?? 0) / pageSize),
      };
    }),

  // Approve/reject COD order
  /**
   * Record what the seller did about a flagged COD order.
   *
   * This used to be approve/reject, and rejecting set the order to cancelled
   * in Sellvio alone — never telling the marketplace. The seller saw a
   * cancelled order and stopped shipping while Flipkart still expected
   * dispatch, then got penalised with nothing here to explain why.
   *
   * A seller cannot decline a marketplace order. They can only cancel, which
   * feeds order defect and cancellation rates and has to be done in the
   * marketplace's own panel. So this records the decision and changes no
   * status — the same rule NDR follows: report and warn, the seller decides.
   */
  recordAction: permissionProcedure("orders.update")
    .input(
      z.object({
        checkId: z.string(),
        action: z.enum([
          "shipping",
          "verified_by_phone",
          "dismissed",
          "cancelled_on_channel",
        ]),
        note: z.string().max(500).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const [result] = await ctx.db
        .update(codFraudChecks)
        .set({
          sellerAction: input.action,
          sellerNote: input.note ?? null,
          reviewedAt: new Date(),
          reviewedBy: ctx.userId,
        })
        .where(
          and(
            eq(codFraudChecks.id, input.checkId),
            eq(codFraudChecks.tenantId, ctx.tenantId)
          )
        )
        .returning();

      if (!result) throw new Error("Flag not found");

      // Noted on the order's timeline so the decision survives next to
      // everything else that happened to it.
      const { recordStatusEvent } = await import("../orders/status-events");
      await recordStatusEvent(ctx.db, {
        tenantId: ctx.tenantId,
        orderId: result.orderId,
        status: `COD risk: ${input.action.replace(/_/g, " ")}`,
        source: "seller",
        sourceRef: ctx.userId,
        raw: { note: input.note },
      });

      return result;
    }),

  // COD stats
  stats: permissionProcedure("orders.view").query(async ({ ctx }) => {
    const [totalCod, pendingReview, highRisk, approved] = await Promise.all([
      ctx.db
        .select({ count: sql<number>`count(*)` })
        .from(codFraudChecks)
        .where(eq(codFraudChecks.tenantId, ctx.tenantId)),
      ctx.db
        .select({ count: sql<number>`count(*)` })
        .from(codFraudChecks)
        .where(
          and(
            eq(codFraudChecks.tenantId, ctx.tenantId),
            sql`${codFraudChecks.isApproved} IS NULL`
          )
        ),
      ctx.db
        .select({ count: sql<number>`count(*)` })
        .from(codFraudChecks)
        .where(
          and(
            eq(codFraudChecks.tenantId, ctx.tenantId),
            eq(codFraudChecks.riskLevel, "high")
          )
        ),
      ctx.db
        .select({ count: sql<number>`count(*)` })
        .from(codFraudChecks)
        .where(
          and(
            eq(codFraudChecks.tenantId, ctx.tenantId),
            eq(codFraudChecks.isApproved, true)
          )
        ),
    ]);

    return {
      totalCod: Number(totalCod[0]?.count ?? 0),
      pendingReview: Number(pendingReview[0]?.count ?? 0),
      highRisk: Number(highRisk[0]?.count ?? 0),
      approved: Number(approved[0]?.count ?? 0),
    };
  }),

  // NDR Management
  ndrList: permissionProcedure("orders.view")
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

      const conditions = [eq(ndrRecords.tenantId, ctx.tenantId)];
      if (status)
        conditions.push(eq(ndrRecords.status, status as typeof ndrRecords.status.enumValues[number]));

      const where = and(...conditions);

      const [data, countResult] = await Promise.all([
        ctx.db
          .select({
            ndr: ndrRecords,
            orderNumber: orders.orderNumber,
            customerName: orders.customerName,
            customerPhone: orders.customerPhone,
          })
          .from(ndrRecords)
          .innerJoin(orders, eq(ndrRecords.orderId, orders.id))
          .where(where)
          .orderBy(desc(ndrRecords.createdAt))
          .limit(pageSize)
          .offset(offset),
        ctx.db
          .select({ count: sql<number>`count(*)` })
          .from(ndrRecords)
          .where(where),
      ]);

      return {
        data,
        total: Number(countResult[0]?.count ?? 0),
        page,
        pageSize,
        totalPages: Math.ceil(Number(countResult[0]?.count ?? 0) / pageSize),
      };
    }),

  // Create NDR record
  createNdr: permissionProcedure("orders.update")
    .input(
      z.object({
        orderId: z.string(),
        reason: z.enum([
          "customer_unavailable",
          "incorrect_address",
          "refused_delivery",
          "phone_unreachable",
          "out_of_delivery_area",
          "address_incomplete",
          "other",
        ]),
        reasonDetail: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const [ndr] = await ctx.db
        .insert(ndrRecords)
        .values({
          tenantId: ctx.tenantId,
          orderId: input.orderId,
          reason: input.reason,
          reasonDetail: input.reasonDetail,
          status: "failed_delivery",
        })
        .returning();
      return ndr;
    }),

  // Update NDR status
  updateNdr: permissionProcedure("orders.update")
    .input(
      z.object({
        ndrId: z.string(),
        status: z.enum([
          "customer_contacted",
          "reattempt_scheduled",
          "reattempt_success",
          "rto_initiated",
          "rto_delivered",
          "resolved",
        ]),
        customerResponse: z.string().optional(),
        reattemptDate: z.string().optional(),
        resolution: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const updates: Record<string, unknown> = { status: input.status };
      if (input.customerResponse)
        updates.customerResponse = input.customerResponse;
      if (input.reattemptDate)
        updates.reattemptDate = new Date(input.reattemptDate);
      if (input.status === "customer_contacted") {
        updates.contactAttempts = sql`${ndrRecords.contactAttempts} + 1`;
        updates.lastContactAt = new Date();
      }
      if (input.status === "resolved") {
        updates.resolvedAt = new Date();
        updates.resolution = input.resolution;
      }

      const [result] = await ctx.db
        .update(ndrRecords)
        .set(updates)
        .where(
          and(
            eq(ndrRecords.id, input.ndrId),
            eq(ndrRecords.tenantId, ctx.tenantId)
          )
        )
        .returning();
      return result;
    }),

  /**
   * Rebuild risk counters from existing order history.
   *
   * Counters are maintained forward from the moment this shipped, so a seller
   * who already has history would otherwise start blind. Safe to re-run: it
   * recomputes from scratch rather than adding to what is there.
   */
  rebuildRiskSignals: permissionProcedure("orders.update").mutation(async ({ ctx }) => {
    const { backfillRiskSignals } = await import("./risk-stats");
    return backfillRiskSignals(ctx.db, ctx.tenantId);
  }),

  /** What the counters currently say — the evidence behind a flag. */
  riskSignals: permissionProcedure("orders.view")
    .input(
      z.object({
        dimension: z.enum(["phone", "pincode", "courier", "address_hash"]),
        limit: z.number().min(1).max(100).default(20),
      })
    )
    .query(async ({ ctx, input }) => {
      const { riskSignalStats } = await import("@repo/db/schema");
      const { tenantRtoBaseline } = await import("./risk-stats");

      const rows = await ctx.db
        .select()
        .from(riskSignalStats)
        .where(
          and(
            eq(riskSignalStats.tenantId, ctx.tenantId),
            eq(riskSignalStats.dimension, input.dimension)
          )
        )
        .orderBy(desc(riskSignalStats.rto), desc(riskSignalStats.orders))
        .limit(input.limit);

      const baseline = await tenantRtoBaseline(ctx.db, ctx.tenantId);
      return { rows, baseline };
    }),
});
