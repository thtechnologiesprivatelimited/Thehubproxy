import { z } from "zod";
import { router, permissionProcedure } from "../../lib/trpc";
import { profitReport } from "./profit";
import { backfillItemCosts } from "./cost";

const DAY = 24 * 60 * 60 * 1000;

export const analyticsRouter = router({
  /** Gross and net profit for a period. See profit.ts for what each means. */
  profit: permissionProcedure("analytics.view")
    .input(
      z.object({
        from: z.string().optional(),
        to: z.string().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const to = input.to ? new Date(input.to) : new Date();
      const from = input.from
        ? new Date(input.from)
        : new Date(to.getTime() - 30 * DAY);
      return profitReport(ctx.db, ctx.tenantId, from, to);
    }),

  /**
   * Fill in costs for orders placed before cost was captured.
   * Uses today's cost price, so the result is marked estimated.
   */
  backfillCosts: permissionProcedure("products.update").mutation(
    async ({ ctx }) => backfillItemCosts(ctx.db, ctx.tenantId)
  ),
});
