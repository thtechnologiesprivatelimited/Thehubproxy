import { z } from "zod";
import { eq, and } from "drizzle-orm";
import { router, protectedProcedure } from "../../lib/trpc";
import { products } from "@repo/db/schema";

export const barcodesRouter = router({
  // Generate barcode value for a product
  generate: protectedProcedure
    .input(z.object({ productId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      // Generate EAN-13 style barcode
      const prefix = "890"; // India GS1 prefix
      const random = Math.floor(Math.random() * 1000000000)
        .toString()
        .padStart(9, "0");
      const digits = prefix + random;
      // Calculate check digit
      let sum = 0;
      for (let i = 0; i < 12; i++) {
        sum += parseInt(digits[i]!) * (i % 2 === 0 ? 1 : 3);
      }
      const checkDigit = (10 - (sum % 10)) % 10;
      const barcode = digits + checkDigit;

      await ctx.db
        .update(products)
        .set({ barcode })
        .where(
          and(
            eq(products.id, input.productId),
            eq(products.tenantId, ctx.tenantId)
          )
        );

      return { barcode };
    }),

  // Lookup by barcode
  lookup: protectedProcedure
    .input(z.object({ barcode: z.string() }))
    .query(async ({ ctx, input }) => {
      const product = await ctx.db.query.products.findFirst({
        where: (p, { eq: e, and: a }) =>
          a(e(p.barcode, input.barcode), e(p.tenantId, ctx.tenantId)),
      });
      return product || null;
    }),

  // Bulk generate barcodes for products without one
  bulkGenerate: protectedProcedure
    .input(z.object({ productIds: z.array(z.string()) }))
    .mutation(async ({ ctx, input }) => {
      const results: { productId: string; barcode: string }[] = [];
      for (const productId of input.productIds) {
        const prefix = "890";
        const random = Math.floor(Math.random() * 1000000000)
          .toString()
          .padStart(9, "0");
        const digits = prefix + random;
        let sum = 0;
        for (let i = 0; i < 12; i++) {
          sum += parseInt(digits[i]!) * (i % 2 === 0 ? 1 : 3);
        }
        const checkDigit = (10 - (sum % 10)) % 10;
        const barcode = digits + checkDigit;

        await ctx.db
          .update(products)
          .set({ barcode })
          .where(
            and(
              eq(products.id, productId),
              eq(products.tenantId, ctx.tenantId)
            )
          );

        results.push({ productId, barcode });
      }
      return results;
    }),
});
