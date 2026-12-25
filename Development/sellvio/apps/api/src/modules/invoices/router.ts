import { z } from "zod";
import { router, permissionProcedure } from "../../lib/trpc";
import { generateInvoice, getInvoiceByOrder, listInvoices } from "./service";

export const invoicesRouter = router({
  generate: permissionProcedure("orders.update")
    .input(
      z.object({
        orderId: z.string(),
        invoiceType: z
          .enum(["supplier_to_reseller", "reseller_to_customer"])
          .optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      return generateInvoice(input.orderId, ctx.tenantId, input.invoiceType);
    }),

  getByOrder: permissionProcedure("orders.view")
    .input(z.object({ orderId: z.string() }))
    .query(async ({ ctx, input }) => {
      return getInvoiceByOrder(input.orderId, ctx.tenantId);
    }),

  list: permissionProcedure("orders.view")
    .input(
      z.object({
        page: z.number().min(1).default(1),
        pageSize: z.number().min(1).max(100).default(20),
      })
    )
    .query(async ({ ctx, input }) => {
      return listInvoices(ctx.tenantId, input.page, input.pageSize);
    }),
});
