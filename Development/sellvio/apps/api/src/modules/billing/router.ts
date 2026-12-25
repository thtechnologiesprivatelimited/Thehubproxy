import { z } from "zod";
import { router, protectedProcedure, permissionProcedure } from "../../lib/trpc";
import { razorpayAdapter } from "../../integrations/razorpay/adapter";
import { PLANS } from "../../lib/plan-config";
import { getUsageSummary } from "../../lib/plan-limits";

export const billingRouter = router({
  // Get current plan info with usage summary
  currentPlan: protectedProcedure.query(async ({ ctx }) => {
    const tenant = await ctx.db.query.tenants.findFirst({
      where: (t, { eq: e }) => e(t.id, ctx.tenantId),
    });

    if (!tenant) return null;

    return getUsageSummary(ctx.tenantId, tenant.plan);
  }),

  // List available plans
  plans: protectedProcedure.query(async () => {
    return Object.values(PLANS).filter(p => p.id !== "enterprise").map(p => ({
      id: p.id,
      name: p.name,
      price: p.price,
      limits: p.limits,
    }));
  }),

  // Create subscription (upgrade) — owner only
  createSubscription: permissionProcedure("billing.manage")
    .input(z.object({
      plan: z.enum(["starter", "growth", "professional"]),
    }))
    .mutation(async ({ ctx, input }) => {
      const razorpayPlanIds: Record<string, string> = {
        starter: process.env.RAZORPAY_PLAN_STARTER || "",
        growth: process.env.RAZORPAY_PLAN_GROWTH || "",
        professional: process.env.RAZORPAY_PLAN_PROFESSIONAL || "",
      };

      const razorpayPlanId = razorpayPlanIds[input.plan];
      if (!razorpayPlanId) {
        throw new Error("Plan not configured in Razorpay");
      }

      // Get user email
      const user = await ctx.db.query.users.findFirst({
        where: (u, { eq: e }) => e(u.id, ctx.userId),
      });

      const subscription = await razorpayAdapter.createSubscription(
        razorpayPlanId,
        user?.email || "",
        user?.phone || undefined
      );

      return {
        subscriptionId: subscription.id,
        shortUrl: subscription.short_url, // Razorpay checkout URL
        status: subscription.status,
      };
    }),

  // Cancel subscription (downgrade to free) — owner only
  cancelSubscription: permissionProcedure("billing.manage")
    .input(z.object({ subscriptionId: z.string() }))
    .mutation(async ({ ctx: _ctx, input }) => {
      await razorpayAdapter.cancelSubscription(input.subscriptionId);

      // Downgrade to free at end of billing cycle
      // The actual downgrade happens via webhook when subscription ends
      return { success: true };
    }),
});
