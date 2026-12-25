import { z } from "zod";
import { router, protectedProcedure } from "../../lib/trpc";
import { whatsappAdapter } from "../../integrations/whatsapp/adapter";

export const notificationsRouter = router({
  /** Send an order notification via WhatsApp */
  sendOrderNotification: protectedProcedure
    .input(
      z.object({
        orderId: z.string(),
        type: z.enum(["confirmation", "shipped", "delivered", "return", "ndr"]),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const order = await ctx.db.query.orders.findFirst({
        where: (o, { eq: e, and: a }) =>
          a(e(o.id, input.orderId), e(o.tenantId, ctx.tenantId)),
      });

      if (!order || !order.customerPhone) {
        return { success: false, error: "Order not found or no phone number" };
      }

      // Public customer tracking page (no login needed)
      const trackingUrl = `${process.env.FRONTEND_URL || "http://localhost:3000"}/track/${order.id}`;

      try {
        switch (input.type) {
          case "confirmation":
            await whatsappAdapter.sendOrderConfirmation(
              order.customerPhone,
              order.orderNumber || order.id,
              order.totalAmount || "0",
              1,
              trackingUrl,
            );
            break;
          case "shipped":
            await whatsappAdapter.sendShippingUpdate(
              order.customerPhone,
              order.orderNumber || order.id,
              order.courierName || "Courier",
              order.trackingNumber || "",
              trackingUrl,
            );
            break;
          case "delivered":
            await whatsappAdapter.sendDeliveryConfirmation(
              order.customerPhone,
              order.orderNumber || order.id,
            );
            break;
          case "return":
            await whatsappAdapter.sendReturnUpdate(
              order.customerPhone,
              order.orderNumber || order.id,
              "Return initiated",
            );
            break;
          case "ndr":
            await whatsappAdapter.sendNdrNotification(
              order.customerPhone,
              order.orderNumber || order.id,
              "Delivery attempt failed",
              trackingUrl,
            );
            break;
        }
        return { success: true };
      } catch (err) {
        return {
          success: false,
          error: err instanceof Error ? err.message : "Send failed",
        };
      }
    }),

  /** Send a custom text message via WhatsApp */
  sendCustomMessage: protectedProcedure
    .input(
      z.object({
        phone: z.string().min(10),
        message: z.string().min(1).max(1000),
      }),
    )
    .mutation(async ({ input }) => {
      try {
        await whatsappAdapter.sendText(input.phone, input.message);
        return { success: true };
      } catch (err) {
        return {
          success: false,
          error: err instanceof Error ? err.message : "Send failed",
        };
      }
    }),

  /** Get notification settings (placeholder for future config) */
  settings: protectedProcedure.query(async () => {
    return {
      whatsappEnabled: !!(
        process.env.WHATSAPP_PHONE_NUMBER_ID &&
        process.env.WHATSAPP_ACCESS_TOKEN
      ),
      autoNotify: {
        orderConfirmation: true,
        shipped: true,
        delivered: false,
        ndr: true,
      },
    };
  }),
});
