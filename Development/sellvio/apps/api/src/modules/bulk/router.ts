import { z } from "zod";
import { eq, and, inArray, desc } from "drizzle-orm";
import { router, permissionProcedure } from "../../lib/trpc";
import { orders, shipments, invoices } from "@repo/db/schema";
import { recordStatusEvent } from "../orders/status-events";
import { generateInvoice } from "../invoices/service";

export const bulkRouter = router({
  // Bulk generate invoices for multiple orders
  generateInvoices: permissionProcedure("orders.update")
    .input(z.object({ orderIds: z.array(z.string()).min(1).max(100) }))
    .mutation(async ({ ctx, input }) => {
      const results: Array<{
        orderId: string;
        invoiceNumber: string | null;
        error: string | null;
      }> = [];

      for (const orderId of input.orderIds) {
        try {
          const invoice = await generateInvoice(orderId, ctx.tenantId);
          results.push({
            orderId,
            invoiceNumber: invoice?.invoiceNumber || null,
            error: null,
          });
        } catch (err) {
          results.push({
            orderId,
            invoiceNumber: null,
            error: err instanceof Error ? err.message : "Failed",
          });
        }
      }

      return {
        total: input.orderIds.length,
        success: results.filter((r) => r.invoiceNumber).length,
        failed: results.filter((r) => r.error).length,
        results,
      };
    }),

  // Bulk get shipping labels (returns array of label URLs)
  getLabels: permissionProcedure("shipping.view")
    .input(z.object({ orderIds: z.array(z.string()).min(1).max(100) }))
    .query(async ({ ctx, input }) => {
      const orderShipments = await ctx.db
        .select({
          orderId: shipments.orderId,
          shipmentId: shipments.id,
          aggregatorOrderId: shipments.aggregatorOrderId,
          labelUrl: shipments.labelUrl,
          awbNumber: shipments.awbNumber,
          courierName: shipments.courierName,
          orderNumber: orders.orderNumber,
        })
        .from(shipments)
        .innerJoin(orders, eq(shipments.orderId, orders.id))
        .where(
          and(
            eq(shipments.tenantId, ctx.tenantId),
            inArray(shipments.orderId, input.orderIds),
          ),
        );

      return {
        labels: orderShipments.map((s) => ({
          orderId: s.orderId,
          orderNumber: s.orderNumber,
          shipmentId: s.shipmentId,
          awbNumber: s.awbNumber,
          courierName: s.courierName,
          labelUrl: s.labelUrl,
        })),
        total: orderShipments.length,
        missing: input.orderIds.length - orderShipments.length,
      };
    }),

  // Bulk update order status
  updateOrderStatus: permissionProcedure("orders.update")
    .input(
      z.object({
        orderIds: z.array(z.string()).min(1).max(100),
        status: z.enum([
          "confirmed",
          "processing",
          "ready_to_ship",
          "shipped",
          "delivered",
          "cancelled",
        ]),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const statusTimestamps: Record<string, Record<string, Date>> = {
        confirmed: { confirmedAt: new Date() },
        shipped: { shippedAt: new Date() },
        delivered: { deliveredAt: new Date() },
        cancelled: { cancelledAt: new Date() },
      };

      const updated = await ctx.db
        .update(orders)
        .set({
          status: input.status,
          ...(statusTimestamps[input.status] || {}),
        })
        .where(
          and(
            eq(orders.tenantId, ctx.tenantId),
            inArray(orders.id, input.orderIds),
          ),
        )
        .returning({ id: orders.id });

      for (const id of input.orderIds) {
        await recordStatusEvent(ctx.db, {
          tenantId: ctx.tenantId,
          orderId: id,
          status: input.status,
          source: "seller",
          sourceRef: ctx.userId,
          raw: { bulk: true },
        });
      }

      // Outcome counters must move here too. The single-order path bumps them,
      // so without this a seller who marks fifty orders delivered in bulk
      // silently degrades their own risk scoring.
      const outcome = { delivered: "delivered", rto: "rto", cancelled: "cancelled" }[
        input.status as "delivered" | "rto" | "cancelled"
      ];
      if (outcome && updated.length > 0) {
        const { bumpRiskSignals } = await import("../cod/risk-stats");
        const rows = await ctx.db.query.orders.findMany({
          where: (o, { eq: e, and: a, inArray: ia }) =>
            a(e(o.tenantId, ctx.tenantId), ia(o.id, input.orderIds)),
          columns: {
            customerPhone: true,
            shippingPincode: true,
            shippingAddress: true,
            courierName: true,
          },
        });
        for (const row of rows) {
          await bumpRiskSignals(ctx.db, ctx.tenantId, row, [
            outcome as "delivered" | "rto" | "cancelled",
          ]);
        }
      }

      return { updated: updated.length };
    }),

  // Bulk get invoice data for printing (returns invoice details)
  getInvoices: permissionProcedure("orders.view")
    .input(z.object({ orderIds: z.array(z.string()).min(1).max(100) }))
    .query(async ({ ctx, input }) => {
      const invoiceList = await ctx.db
        .select()
        .from(invoices)
        .where(
          and(
            eq(invoices.tenantId, ctx.tenantId),
            inArray(invoices.orderId, input.orderIds),
          ),
        )
        .orderBy(desc(invoices.createdAt));

      return {
        invoices: invoiceList,
        total: invoiceList.length,
        missing: input.orderIds.length - invoiceList.length,
      };
    }),

  // Get manifest data (summary of all shipments for courier pickup)
  generateManifest: permissionProcedure("shipping.view")
    .input(
      z.object({
        shipmentIds: z.array(z.string()).min(1).max(100),
      }),
    )
    .query(async ({ ctx, input }) => {
      const manifestShipments = await ctx.db
        .select({
          shipment: shipments,
          orderNumber: orders.orderNumber,
          customerName: orders.customerName,
          shippingCity: orders.shippingCity,
          shippingPincode: orders.shippingPincode,
          totalAmount: orders.totalAmount,
          isCod: orders.isCod,
        })
        .from(shipments)
        .innerJoin(orders, eq(shipments.orderId, orders.id))
        .where(
          and(
            eq(shipments.tenantId, ctx.tenantId),
            inArray(shipments.id, input.shipmentIds),
          ),
        );

      const totalWeight = manifestShipments.reduce(
        (sum, s) => sum + parseFloat(s.shipment.weight || "0"),
        0,
      );
      const totalCod = manifestShipments
        .filter((s) => s.isCod)
        .reduce((sum, s) => sum + parseFloat(s.totalAmount), 0);

      return {
        date: new Date().toISOString(),
        shipments: manifestShipments.map((s) => ({
          orderNumber: s.orderNumber,
          awbNumber: s.shipment.awbNumber,
          courierName: s.shipment.courierName,
          customerName: s.customerName,
          city: s.shippingCity,
          pincode: s.shippingPincode,
          weight: s.shipment.weight,
          amount: s.totalAmount,
          isCod: s.isCod,
        })),
        summary: {
          totalShipments: manifestShipments.length,
          totalWeight: totalWeight.toFixed(2),
          totalCodAmount: totalCod.toFixed(2),
          codCount: manifestShipments.filter((s) => s.isCod).length,
          prepaidCount: manifestShipments.filter((s) => !s.isCod).length,
        },
      };
    }),
});
