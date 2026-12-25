import { z } from "zod";
import { eq, and, desc, sql } from "drizzle-orm";
import { router, permissionProcedure } from "../../lib/trpc";
import { shipments, orders } from "@repo/db/schema";
import {
  getShippingRates,
  bookShipment,
  trackShipment,
  getShipmentLabel,
  checkPincodeServiceable,
  cancelShipment,
} from "./service";

export const shippingRouter = router({
  list: permissionProcedure("shipping.view")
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

      const conditions = [eq(shipments.tenantId, ctx.tenantId)];
      if (status) {
        conditions.push(eq(shipments.status, status as any));
      }

      const where = and(...conditions);

      const [data, countResult] = await Promise.all([
        ctx.db
          .select({
            id: shipments.id,
            tenantId: shipments.tenantId,
            orderId: shipments.orderId,
            aggregator: shipments.aggregator,
            aggregatorOrderId: shipments.aggregatorOrderId,
            courierName: shipments.courierName,
            trackingNumber: shipments.trackingNumber,
            awbNumber: shipments.awbNumber,
            labelUrl: shipments.labelUrl,
            manifestUrl: shipments.manifestUrl,
            status: shipments.status,
            shippingCost: shipments.shippingCost,
            weight: shipments.weight,
            estimatedDelivery: shipments.estimatedDelivery,
            deliveredAt: shipments.deliveredAt,
            createdAt: shipments.createdAt,
            updatedAt: shipments.updatedAt,
            orderNumber: orders.orderNumber,
            customerName: orders.customerName,
          })
          .from(shipments)
          .leftJoin(orders, eq(shipments.orderId, orders.id))
          .where(where)
          .orderBy(desc(shipments.createdAt))
          .limit(pageSize)
          .offset(offset),
        ctx.db
          .select({ count: sql<number>`count(*)` })
          .from(shipments)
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

  getById: permissionProcedure("shipping.view")
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      const [shipment] = await ctx.db
        .select()
        .from(shipments)
        .where(
          and(eq(shipments.id, input.id), eq(shipments.tenantId, ctx.tenantId))
        );

      return shipment ?? null;
    }),

  updateStatus: permissionProcedure("shipping.book")
    .input(
      z.object({
        id: z.string(),
        status: z.enum([
          "created",
          "pickup_scheduled",
          "picked_up",
          "in_transit",
          "out_for_delivery",
          "delivered",
          "rto_initiated",
          "rto_delivered",
          "cancelled",
        ]),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const result = await ctx.db
        .update(shipments)
        .set({
          status: input.status,
          ...(input.status === "delivered" ? { deliveredAt: new Date() } : {}),
        })
        .where(
          and(eq(shipments.id, input.id), eq(shipments.tenantId, ctx.tenantId))
        )
        .returning();

      return result[0];
    }),

  // --- Shiprocket integration routes ---

  getRates: permissionProcedure("shipping.view")
    .input(
      z.object({
        pickupPincode: z.string(),
        deliveryPincode: z.string(),
        weight: z.number(),
        codAmount: z.number().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      return getShippingRates(
        ctx.tenantId,
        input.pickupPincode,
        input.deliveryPincode,
        input.weight,
        input.codAmount
      );
    }),

  book: permissionProcedure("shipping.book")
    .input(z.object({ orderId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      return bookShipment(input.orderId, ctx.tenantId);
    }),

  track: permissionProcedure("shipping.view")
    .input(z.object({ awbNumber: z.string() }))
    .query(async ({ ctx, input }) => {
      return trackShipment(ctx.tenantId, input.awbNumber);
    }),

  getLabel: permissionProcedure("shipping.view")
    .input(z.object({ shipmentId: z.string() }))
    .query(async ({ ctx, input }) => {
      return getShipmentLabel(ctx.tenantId, input.shipmentId);
    }),

  cancel: permissionProcedure("shipping.book")
    .input(z.object({ shipmentId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      return cancelShipment(input.shipmentId, ctx.tenantId);
    }),

  // Pincode serviceability check — answered by the courier, not by guesswork.
  checkPincode: permissionProcedure("shipping.view")
    .input(
      z.object({
        deliveryPincode: z.string(),
        pickupPincode: z.string().optional(),
        weight: z.number().positive().max(50).default(0.5),
      })
    )
    .query(async ({ ctx, input }) => {
      return checkPincodeServiceable(
        ctx.tenantId,
        input.deliveryPincode,
        input.pickupPincode,
        input.weight
      );
    }),
});
