import { z } from "zod";
import { eq, and, desc, sql, inArray, gte, lte } from "drizzle-orm";
import { router, protectedProcedure, permissionProcedure } from "../../lib/trpc";
import { orders, orderItems, inventory, inventoryLogs, orderStatusEvents, codFraudChecks } from "@repo/db/schema";
import { recordStatusEvent, detectStatusConflicts } from "./status-events";
import { logActivity } from "../../lib/audit";
import { pushOrderStatusToChannel } from "../../lib/sync-engine";
import { deductInventory } from "../../lib/inventory-ops";


/**
 * What a packer is allowed to see of an order.
 *
 * A packer needs the order number and what goes in the box. They do not need
 * the buyer's name, phone, email or address, and they do not need to know what
 * anything cost. Stripping it here rather than in the interface matters: the
 * dashboard could hide these fields perfectly and they would still sit in the
 * API response for anyone who opens developer tools.
 */
function stripForPacker<T extends Record<string, unknown>>(order: T): T {
  return {
    ...order,
    customerName: null,
    customerPhone: null,
    customerEmail: null,
    shippingAddress: null,
    customerCity: null,
    subtotal: null,
    shippingCharge: null,
    totalAmount: null,
    riskReasons: null,
  };
}

const isPacker = (role: string | null | undefined) => role === "packer";

export const ordersRouter = router({
  /**
   * What to pull off the shelves right now, totalled by SKU.
   *
   * A seller shipping a few hundred a day was walking the racks per order and
   * picking from memory. Aggregating by SKU means one trip per product instead
   * of one trip per order, which is where the miscounts came from.
   *
   * Deliberately excludes `unverified` and `pending`: those are orders the
   * channel has not confirmed, and picking stock for an order that then
   * cancels is how sellable stock goes missing.
   */
  pickList: permissionProcedure("orders.view").query(async ({ ctx }) => {
    const PICKABLE = ["confirmed", "processing", "ready_to_ship"];

    const rows = await ctx.db
      .select({
        sku: orderItems.sku,
        name: orderItems.name,
        productId: orderItems.productId,
        quantity: sql<number>`sum(${orderItems.quantity})`,
        orderCount: sql<number>`count(distinct ${orderItems.orderId})`,
      })
      .from(orderItems)
      .innerJoin(orders, eq(orderItems.orderId, orders.id))
      .where(
        and(
          eq(orders.tenantId, ctx.tenantId),
          inArray(orders.status, PICKABLE as never)
        )
      )
      .groupBy(orderItems.sku, orderItems.name, orderItems.productId)
      .orderBy(desc(sql`sum(${orderItems.quantity})`));

    const [totals] = await ctx.db
      .select({ orders: sql<number>`count(*)` })
      .from(orders)
      .where(
        and(
          eq(orders.tenantId, ctx.tenantId),
          inArray(orders.status, PICKABLE as never)
        )
      );

    return {
      items: rows.map((r) => ({
        ...r,
        quantity: Number(r.quantity),
        orderCount: Number(r.orderCount),
      })),
      orderCount: Number(totals?.orders ?? 0),
    };
  }),

  list: protectedProcedure
    .input(
      z.object({
        page: z.number().min(1).default(1),
        pageSize: z.number().min(1).max(100).default(20),
        status: z.string().optional(),
        channel: z.string().optional(),
        fromDate: z.string().optional(),
        toDate: z.string().optional(),
        search: z.string().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const { page, pageSize, status, channel, fromDate, toDate, search } = input;
      const offset = (page - 1) * pageSize;

      const conditions = [eq(orders.tenantId, ctx.tenantId)];
      if (status) {
        conditions.push(eq(orders.status, status as any));
      }
      if (channel) {
        conditions.push(eq(orders.channel, channel));
      }
      if (fromDate) {
        conditions.push(gte(orders.orderedAt, new Date(fromDate)));
      }
      if (toDate) {
        conditions.push(lte(orders.orderedAt, new Date(toDate)));
      }
      if (search) {
        const escaped = search.replace(/[%_\\]/g, '\\$&');
        conditions.push(
          sql`(${orders.orderNumber} ILIKE ${'%' + escaped + '%'} ESCAPE '\\' OR ${orders.customerName} ILIKE ${'%' + escaped + '%'} ESCAPE '\\' OR ${orders.customerPhone} ILIKE ${'%' + escaped + '%'} ESCAPE '\\')`
        );
      }

      const where = and(...conditions);

      const [data, countResult] = await Promise.all([
        ctx.db
          .select()
          .from(orders)
          .where(where)
          .orderBy(desc(orders.orderedAt))
          .limit(pageSize)
          .offset(offset),
        ctx.db
          .select({ count: sql<number>`count(*)` })
          .from(orders)
          .where(where),
      ]);

      const total = Number(countResult[0]?.count ?? 0);

      // Attach COD risk so the seller sees the flag on the list, before
      // shipping. A score that only exists on a detail page nobody opens is
      // not a warning.
      let withRisk = data as Array<Record<string, unknown>>;
      if (data.length > 0) {
        const { codFraudChecks } = await import("@repo/db/schema");
        const checks = await ctx.db
          .select({
            orderId: codFraudChecks.orderId,
            riskLevel: codFraudChecks.riskLevel,
            riskScore: codFraudChecks.riskScore,
            riskReasons: codFraudChecks.riskReasons,
          })
          .from(codFraudChecks)
          .where(
            and(
              eq(codFraudChecks.tenantId, ctx.tenantId),
              inArray(
                codFraudChecks.orderId,
                data.map((o) => o.id)
              )
            )
          );
        const byOrder = new Map(checks.map((c) => [c.orderId, c]));
        withRisk = data.map((o) => {
          const c = byOrder.get(o.id);
          return {
            ...o,
            // Hours until dispatch is due. Negative means the window closed.
            dispatchHoursLeft: o.slaDeadline
              ? Math.round(
                  ((new Date(o.slaDeadline as unknown as string).getTime() -
                    Date.now()) /
                    3600_000) *
                    10
                ) / 10
              : null,
            riskLevel: c?.riskLevel ?? null,
            riskScore: c?.riskScore ?? null,
            riskReasons: c?.riskReasons ?? null,
          };
        });
      }

      return {
        data: isPacker(ctx.userRole)
          ? withRisk.map((o) => stripForPacker(o))
          : withRisk,
        total,
        page,
        pageSize,
        totalPages: Math.ceil(total / pageSize),
      };
    }),

  getById: protectedProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      const [order] = await ctx.db
        .select()
        .from(orders)
        .where(
          and(eq(orders.id, input.id), eq(orders.tenantId, ctx.tenantId))
        );

      if (!order) return null;

      const [items, shipment, invoice, returnRecord, payment] = await Promise.all([
        ctx.db
          .select()
          .from(orderItems)
          .where(eq(orderItems.orderId, input.id)),
        ctx.db.query.shipments.findFirst({
          where: (s, { eq: e }) => e(s.orderId, input.id),
        }),
        ctx.db.query.invoices.findFirst({
          where: (inv, { eq: e }) => e(inv.orderId, input.id),
        }),
        ctx.db.query.returns.findFirst({
          where: (r, { eq: e }) => e(r.orderId, input.id),
        }),
        ctx.db.query.payments.findFirst({
          where: (p, { eq: e }) => e(p.orderId, input.id),
        }),
      ]);

      // Risk drives whether the detail page nudges for a packing video, so it
      // has to be here too, not only on the list.
      const [risk] = await ctx.db
        .select({
          riskLevel: codFraudChecks.riskLevel,
          riskScore: codFraudChecks.riskScore,
          riskReasons: codFraudChecks.riskReasons,
        })
        .from(codFraudChecks)
        .where(
          and(
            eq(codFraudChecks.tenantId, ctx.tenantId),
            eq(codFraudChecks.orderId, input.id)
          )
        )
        .limit(1);

      const full = {
        ...order,
        items,
        shipment: shipment ?? null,
        invoice: invoice ?? null,
        return: returnRecord ?? null,
        payment: payment ?? null,
        riskLevel: risk?.riskLevel ?? null,
        riskScore: risk?.riskScore ?? null,
        riskReasons: risk?.riskReasons ?? null,
      };

      return isPacker(ctx.userRole) ? stripForPacker(full) : full;
    }),

  updateStatus: permissionProcedure("orders.update")
    .input(
      z.object({
        id: z.string(),
        status: z.enum([
          "pending",
          "confirmed",
          "processing",
          "ready_to_ship",
          "shipped",
          "in_transit",
          "out_for_delivery",
          "delivered",
          "cancelled",
          "returned",
          "rto",
        ]),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const statusTimestamps: Record<string, Partial<typeof orders.$inferInsert>> = {
        confirmed: { confirmedAt: new Date() },
        shipped: { shippedAt: new Date() },
        delivered: { deliveredAt: new Date() },
        cancelled: { cancelledAt: new Date() },
      };

      const result = await ctx.db
        .update(orders)
        .set({
          status: input.status,
          ...statusTimestamps[input.status],
        })
        .where(
          and(eq(orders.id, input.id), eq(orders.tenantId, ctx.tenantId))
        )
        .returning();

      await recordStatusEvent(ctx.db, {
        tenantId: ctx.tenantId,
        orderId: input.id,
        status: input.status,
        source: "seller",
        sourceRef: ctx.userId,
      });

      // Outcome counters feed the next order's risk score.
      const outcome = { delivered: "delivered", rto: "rto", cancelled: "cancelled" }[
        input.status as "delivered" | "rto" | "cancelled"
      ];
      if (outcome && result[0]) {
        const { bumpRiskSignals } = await import("../cod/risk-stats");
        await bumpRiskSignals(ctx.db, ctx.tenantId, result[0], [
          outcome as "delivered" | "rto" | "cancelled",
        ]);
      }

      // Audit log
      await logActivity(ctx.tenantId, ctx.userId, "User", "order.status_updated", "order", input.id, { status: input.status });

      // Auto-push status to marketplace channel (background, log failures)
      const updatedOrder = result[0];
      if (updatedOrder?.channelOrderId && updatedOrder.channel) {
        pushOrderStatusToChannel(
          ctx.tenantId,
          updatedOrder.channel,
          updatedOrder.channelOrderId,
          input.status,
          updatedOrder.trackingNumber,
          updatedOrder.courierName
        ).catch((err) => {
          console.error(`[OrderSync] Failed to push status ${input.status} for order ${input.id} to ${updatedOrder.channel}:`, err instanceof Error ? err.message : err);
        });
      }

      // Deduct inventory when order is shipped (reserved → actual deduction)
      if (input.status === "shipped" && result[0]) {
        await deductInventory(ctx.tenantId, input.id).catch((err) => {
          console.error(`[Inventory] Failed to deduct inventory for shipped order ${input.id}:`, err instanceof Error ? err.message : err);
        });
      }

      // Auto-restore inventory on cancellation
      if (input.status === "cancelled" && result[0]) {
        const items = await ctx.db.query.orderItems.findMany({
          where: (oi, { eq: e }) => e(oi.orderId, input.id),
        });

        for (const item of items) {
          if (item.productId) {
            // Find the inventory record
            const inv = await ctx.db.query.inventory.findFirst({
              where: (i, { eq: e, and: a }) =>
                a(e(i.productId, item.productId!), e(i.tenantId, ctx.tenantId)),
            });

            if (inv) {
              const prevQty = inv.quantity;
              const newQty = prevQty + item.quantity;

              // Restore stock and clear reservation
              await ctx.db
                .update(inventory)
                .set({
                  quantity: newQty,
                  reservedQuantity: Math.max(0, inv.reservedQuantity - item.quantity),
                })
                .where(eq(inventory.id, inv.id));

              // Log the restoration
              await ctx.db.insert(inventoryLogs).values({
                tenantId: ctx.tenantId,
                productId: item.productId!,
                warehouseId: inv.warehouseId,
                previousQuantity: prevQty,
                newQuantity: newQty,
                change: item.quantity,
                reason: "order_cancelled",
                referenceId: input.id,
                referenceType: "order",
              });
            }
          }
        }
      }

      return result[0];
    }),

  stats: protectedProcedure
    .input(
      z
        .object({
          from: z.string().optional(),
          to: z.string().optional(),
          channel: z.string().optional(),
        })
        .optional()
    )
    .query(async ({ ctx, input }) => {
      const today = new Date();
      today.setHours(0, 0, 0, 0);

      // Base conditions with optional date/channel filters
      const baseConditions = [eq(orders.tenantId, ctx.tenantId)];
      if (input?.from) baseConditions.push(gte(orders.orderedAt, new Date(input.from)));
      if (input?.to) baseConditions.push(lte(orders.orderedAt, new Date(input.to)));
      if (input?.channel) baseConditions.push(eq(orders.channel, input.channel));

      const baseWhere = and(...baseConditions);

      const [totalResult, pendingResult, todayResult, revenueResult, todayRevenueResult, channelBreakdown] =
        await Promise.all([
          ctx.db
            .select({ count: sql<number>`count(*)` })
            .from(orders)
            .where(baseWhere),
          ctx.db
            .select({ count: sql<number>`count(*)` })
            .from(orders)
            .where(and(...baseConditions, eq(orders.status, "pending"))),
          ctx.db
            .select({ count: sql<number>`count(*)` })
            .from(orders)
            .where(
              and(
                eq(orders.tenantId, ctx.tenantId),
                gte(orders.createdAt, today),
                ...(input?.channel ? [eq(orders.channel, input.channel)] : [])
              )
            ),
          ctx.db
            .select({
              total: sql<number>`coalesce(sum(${orders.totalAmount}::numeric), 0)`,
            })
            .from(orders)
            .where(and(...baseConditions, eq(orders.status, "delivered"))),
          ctx.db
            .select({
              total: sql<number>`coalesce(sum(${orders.totalAmount}::numeric), 0)`,
            })
            .from(orders)
            .where(
              and(
                eq(orders.tenantId, ctx.tenantId),
                gte(orders.createdAt, today),
                ...(input?.channel ? [eq(orders.channel, input.channel)] : [])
              )
            ),
          ctx.db
            .select({
              channel: orders.channel,
              count: sql<number>`count(*)::int`,
              revenue: sql<number>`coalesce(sum(${orders.totalAmount}::numeric), 0)`,
            })
            .from(orders)
            .where(baseWhere)
            .groupBy(orders.channel),
        ]);

      return {
        totalOrders: Number(totalResult[0]?.count ?? 0),
        pendingOrders: Number(pendingResult[0]?.count ?? 0),
        todayOrders: Number(todayResult[0]?.count ?? 0),
        totalRevenue: Number(revenueResult[0]?.total ?? 0),
        todayRevenue: Number(todayRevenueResult[0]?.total ?? 0),
        channelBreakdown: channelBreakdown.map((c) => ({
          channel: c.channel,
          count: Number(c.count),
          revenue: Number(c.revenue),
        })),
      };
    }),

  // Set SLA deadline for an order
  setSla: permissionProcedure("orders.update")
    .input(z.object({
      orderId: z.string(),
      slaDeadline: z.string(), // ISO date string
    }))
    .mutation(async ({ ctx, input }) => {
      const [result] = await ctx.db.update(orders)
        .set({ slaDeadline: new Date(input.slaDeadline) })
        .where(and(eq(orders.id, input.orderId), eq(orders.tenantId, ctx.tenantId)))
        .returning();
      return result;
    }),

  // SLA breached orders — orders past their SLA deadline
  slaBreached: protectedProcedure
    .input(z.object({
      page: z.number().min(1).default(1),
      pageSize: z.number().min(1).max(100).default(20),
    }))
    .query(async ({ ctx, input }) => {
      const now = new Date();
      const offset = (input.page - 1) * input.pageSize;

      // A dispatch SLA is met by dispatching. The old condition counted every
      // shipped-but-undelivered order as a breach, which is most of a healthy
      // seller's in-flight orders.
      const { breachedCondition } = await import("./sla");
      const conditions = [
        eq(orders.tenantId, ctx.tenantId),
        breachedCondition(now),
      ];

      const where = and(...conditions);

      const [data, countResult] = await Promise.all([
        ctx.db.select()
          .from(orders)
          .where(where)
          .orderBy(orders.slaDeadline)
          .limit(input.pageSize)
          .offset(offset),
        ctx.db.select({ count: sql<number>`count(*)` })
          .from(orders)
          .where(where),
      ]);

      return {
        data,
        total: Number(countResult[0]?.count ?? 0),
        page: input.page,
        pageSize: input.pageSize,
        totalPages: Math.ceil(Number(countResult[0]?.count ?? 0) / input.pageSize),
      };
    }),

  // Auto-set SLA based on channel rules
  autoSetSla: protectedProcedure
    .input(z.object({ orderId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const order = await ctx.db.query.orders.findFirst({
        where: (o, { eq: e, and: a }) => a(e(o.id, input.orderId), e(o.tenantId, ctx.tenantId)),
      });

      if (!order) return null;

      // Uses the window the seller set for this channel, falling back to a
      // conservative default rather than a guess presented as a rule.
      const { dispatchDeadline } = await import("./sla");
      const channelRow = await ctx.db.query.channels.findFirst({
        where: (ch, { eq: e, and: a }) =>
          a(e(ch.tenantId, ctx.tenantId), e(ch.type, order.channel as never)),
        columns: { slaHours: true },
      });
      const deadline = dispatchDeadline(
        order.orderedAt,
        order.channel,
        channelRow?.slaHours
      );

      const [result] = await ctx.db.update(orders)
        .set({ slaDeadline: deadline })
        .where(eq(orders.id, input.orderId))
        .returning();

      return result;
    }),

  /**
   * Full status timeline for one order, with any conflicts the timeline shows.
   *
   * The order's own `status` column says where it is. This says who claimed
   * what, when, and whether those claims agree.
   */
  statusHistory: protectedProcedure
    .input(z.object({ orderId: z.string() }))
    .query(async ({ ctx, input }) => {
      const events = await ctx.db
        .select({
          id: orderStatusEvents.id,
          status: orderStatusEvents.status,
          normalized: orderStatusEvents.normalized,
          source: orderStatusEvents.source,
          sourceRef: orderStatusEvents.sourceRef,
          occurredAt: orderStatusEvents.occurredAt,
          recordedAt: orderStatusEvents.recordedAt,
        })
        .from(orderStatusEvents)
        .where(
          and(
            eq(orderStatusEvents.tenantId, ctx.tenantId),
            eq(orderStatusEvents.orderId, input.orderId)
          )
        )
        .orderBy(desc(orderStatusEvents.occurredAt));

      const conflicts = await detectStatusConflicts(
        ctx.db,
        ctx.tenantId,
        input.orderId
      );

      return { events, conflicts };
    }),

  /**
   * A packer confirms a parcel is packed.
   *
   * Deliberately not a general status update: it only ever moves an order to
   * ready_to_ship. A packer should be able to say "this is boxed" without
   * being able to mark anything delivered or cancelled.
   *
   * The event is recorded against the acting user, so the seller can see who
   * packed what without asking anyone.
   */
  markPacked: permissionProcedure("orders.pack")
    .input(z.object({ orderId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const [updated] = await ctx.db
        .update(orders)
        .set({ status: "ready_to_ship" })
        .where(
          and(
            eq(orders.id, input.orderId),
            eq(orders.tenantId, ctx.tenantId)
          )
        )
        .returning({ id: orders.id, orderNumber: orders.orderNumber });

      if (!updated) throw new Error("Order not found");

      await recordStatusEvent(ctx.db, {
        tenantId: ctx.tenantId,
        orderId: input.orderId,
        status: "packed",
        source: "seller",
        sourceRef: ctx.userId,
        raw: { by: ctx.userRole },
      });

      return { ok: true, orderNumber: updated.orderNumber };
    }),

  /** Record a sale made in person. Creates a delivered order and moves stock. */
  createOffline: permissionProcedure("orders.create")
    .input(
      z.object({
        warehouseId: z.string(),
        lines: z
          .array(
            z.object({
              productId: z.string(),
              quantity: z.number().int().positive().max(10000),
              unitPrice: z.number().nonnegative().optional(),
            })
          )
          .min(1)
          .max(200),
        paymentMethod: z.enum(["cash", "upi", "card", "other"]).default("cash"),
        customerName: z.string().max(120).optional(),
        customerPhone: z.string().max(20).optional(),
        note: z.string().max(500).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { createOfflineSale } = await import("./offline");
      const sale = await createOfflineSale(ctx.db, ctx.tenantId, input);

      await recordStatusEvent(ctx.db, {
        tenantId: ctx.tenantId,
        orderId: sale.orderId,
        status: "sold in person",
        source: "seller",
        sourceRef: ctx.userId,
        raw: { paymentMethod: input.paymentMethod, note: input.note },
      });

      return sale;
    }),
});
