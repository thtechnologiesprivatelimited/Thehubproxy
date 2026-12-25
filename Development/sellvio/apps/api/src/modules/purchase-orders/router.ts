import { z } from "zod";
import { eq, and, desc, sql } from "drizzle-orm";
import { router, protectedProcedure } from "../../lib/trpc";
import {
  purchaseOrders,
  purchaseOrderItems,
  inventory,
  inventoryLogs,
} from "@repo/db/schema";

export const purchaseOrdersRouter = router({
  list: protectedProcedure
    .input(
      z.object({
        page: z.number().min(1).default(1),
        pageSize: z.number().min(1).max(100).default(20),
        status: z
          .enum([
            "draft",
            "sent",
            "partially_received",
            "received",
            "cancelled",
          ])
          .optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const { page, pageSize, status } = input;
      const conditions = [eq(purchaseOrders.tenantId, ctx.tenantId)];
      if (status) conditions.push(eq(purchaseOrders.status, status));

      const [data, countResult] = await Promise.all([
        ctx.db
          .select()
          .from(purchaseOrders)
          .where(and(...conditions))
          .orderBy(desc(purchaseOrders.createdAt))
          .limit(pageSize)
          .offset((page - 1) * pageSize),
        ctx.db
          .select({ count: sql<number>`count(*)::int` })
          .from(purchaseOrders)
          .where(and(...conditions)),
      ]);

      return { data, total: countResult[0]?.count ?? 0, page, pageSize };
    }),

  getById: protectedProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      const po = await ctx.db.query.purchaseOrders.findFirst({
        where: (p, { eq: e, and: a }) =>
          a(e(p.id, input.id), e(p.tenantId, ctx.tenantId)),
      });
      if (!po) return null;
      const items = await ctx.db
        .select()
        .from(purchaseOrderItems)
        .where(eq(purchaseOrderItems.purchaseOrderId, po.id));
      return { ...po, items };
    }),

  create: protectedProcedure
    .input(
      z.object({
        supplierName: z.string().min(1),
        supplierEmail: z.string().email().optional(),
        supplierPhone: z.string().optional(),
        warehouseId: z.string().optional(),
        expectedDate: z.string().optional(),
        notes: z.string().optional(),
        items: z.array(
          z.object({
            productId: z.string().optional(),
            name: z.string(),
            sku: z.string().optional(),
            quantity: z.number().min(1),
            unitCost: z.number().min(0),
          })
        ),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { items, expectedDate, ...data } = input;
      const totalAmount = items.reduce(
        (sum, i) => sum + i.quantity * i.unitCost,
        0
      );
      const poNumber = `PO-${Date.now().toString(36).toUpperCase()}`;

      const [po] = await ctx.db
        .insert(purchaseOrders)
        .values({
          ...data,
          tenantId: ctx.tenantId,
          poNumber,
          totalAmount: String(totalAmount),
          expectedDate: expectedDate ? new Date(expectedDate) : undefined,
        })
        .returning();

      if (po && items.length > 0) {
        await ctx.db.insert(purchaseOrderItems).values(
          items.map((item) => ({
            purchaseOrderId: po.id,
            productId: item.productId,
            name: item.name,
            sku: item.sku,
            quantity: item.quantity,
            unitCost: String(item.unitCost),
            totalCost: String(item.quantity * item.unitCost),
          }))
        );
      }

      return po;
    }),

  // GRN — Goods Received Note (receive stock)
  receiveItems: protectedProcedure
    .input(
      z.object({
        purchaseOrderId: z.string(),
        items: z.array(
          z.object({
            itemId: z.string(),
            receivedQuantity: z.number().min(0),
          })
        ),
      })
    )
    .mutation(async ({ ctx, input }) => {
      for (const item of input.items) {
        // Update PO item received qty
        const [poItem] = await ctx.db
          .update(purchaseOrderItems)
          .set({ receivedQuantity: item.receivedQuantity })
          .where(eq(purchaseOrderItems.id, item.itemId))
          .returning();

        // Add to inventory if product linked
        if (poItem?.productId) {
          const inv = await ctx.db.query.inventory.findFirst({
            where: (i, { eq: e, and: a }) =>
              a(
                e(i.productId, poItem.productId!),
                e(i.tenantId, ctx.tenantId)
              ),
          });

          if (inv) {
            const prevQty = inv.quantity;
            const newQty = prevQty + item.receivedQuantity;
            await ctx.db
              .update(inventory)
              .set({ quantity: newQty })
              .where(eq(inventory.id, inv.id));
            await ctx.db.insert(inventoryLogs).values({
              tenantId: ctx.tenantId,
              productId: poItem.productId!,
              warehouseId: inv.warehouseId,
              previousQuantity: prevQty,
              newQuantity: newQty,
              change: item.receivedQuantity,
              reason: "purchase_order_received",
              referenceId: input.purchaseOrderId,
              referenceType: "purchase_order",
            });
          }
        }
      }

      // Check if all items received → update PO status
      const allItems = await ctx.db
        .select()
        .from(purchaseOrderItems)
        .where(
          eq(purchaseOrderItems.purchaseOrderId, input.purchaseOrderId)
        );
      const allReceived = allItems.every(
        (i) => i.receivedQuantity >= i.quantity
      );
      const someReceived = allItems.some((i) => i.receivedQuantity > 0);

      await ctx.db
        .update(purchaseOrders)
        .set({
          status: allReceived
            ? "received"
            : someReceived
              ? "partially_received"
              : "sent",
          receivedAt: allReceived ? new Date() : undefined,
        })
        .where(eq(purchaseOrders.id, input.purchaseOrderId));

      return { success: true };
    }),

  // Vendor aggregation — unique suppliers from purchase orders
  vendors: protectedProcedure.query(async ({ ctx }) => {
    const results = await ctx.db
      .select({
        supplierName: purchaseOrders.supplierName,
        supplierEmail: purchaseOrders.supplierEmail,
        supplierPhone: purchaseOrders.supplierPhone,
        totalOrders: sql<number>`count(*)::int`,
        totalAmount: sql<string>`coalesce(sum(${purchaseOrders.totalAmount}::numeric), 0)::text`,
        lastOrderDate: sql<Date>`max(${purchaseOrders.createdAt})`,
      })
      .from(purchaseOrders)
      .where(eq(purchaseOrders.tenantId, ctx.tenantId))
      .groupBy(
        purchaseOrders.supplierName,
        purchaseOrders.supplierEmail,
        purchaseOrders.supplierPhone
      );
    return results;
  }),

  // PO history for a specific vendor
  vendorHistory: protectedProcedure
    .input(z.object({ supplierName: z.string() }))
    .query(async ({ ctx, input }) => {
      const data = await ctx.db
        .select()
        .from(purchaseOrders)
        .where(
          and(
            eq(purchaseOrders.tenantId, ctx.tenantId),
            eq(purchaseOrders.supplierName, input.supplierName)
          )
        )
        .orderBy(desc(purchaseOrders.createdAt));
      return data;
    }),

  updateStatus: protectedProcedure
    .input(
      z.object({
        id: z.string(),
        status: z.enum([
          "draft",
          "sent",
          "partially_received",
          "received",
          "cancelled",
        ]),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const [result] = await ctx.db
        .update(purchaseOrders)
        .set({ status: input.status })
        .where(
          and(
            eq(purchaseOrders.id, input.id),
            eq(purchaseOrders.tenantId, ctx.tenantId)
          )
        )
        .returning();
      return result;
    }),
});
