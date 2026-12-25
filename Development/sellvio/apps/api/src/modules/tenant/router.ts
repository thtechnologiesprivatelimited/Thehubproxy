import { z } from "zod";
import { eq } from "drizzle-orm";
import { router, protectedProcedure, permissionProcedure } from "../../lib/trpc";
import { tenants } from "@repo/db/schema";
import { logActivity } from "../../lib/audit";

/** Seller-facing business profile (the tenant's own record). */
export const tenantRouter = router({
  get: protectedProcedure.query(async ({ ctx }) => {
    const tenant = await ctx.db.query.tenants.findFirst({
      where: (t, { eq: e }) => e(t.id, ctx.tenantId),
    });
    if (!tenant) return null;
    return {
      businessName: tenant.name,
      gstNumber: tenant.gstNumber,
      pan: tenant.pan,
      phone: tenant.phone,
      email: tenant.email,
      address: tenant.address,
      city: tenant.city,
      state: tenant.state,
      pincode: tenant.pincode,
      plan: tenant.plan,
    };
  }),

  update: permissionProcedure("settings.manage")
    .input(
      z.object({
        businessName: z.string().min(1).max(120).optional(),
        gstNumber: z.string().max(20).optional(),
        pan: z.string().max(12).optional(),
        phone: z.string().max(15).optional(),
        address: z.string().max(300).optional(),
        city: z.string().max(60).optional(),
        state: z.string().max(60).optional(),
        pincode: z.string().max(8).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { businessName, ...rest } = input;
      const [updated] = await ctx.db
        .update(tenants)
        .set({
          ...(businessName ? { name: businessName } : {}),
          ...rest,
        })
        .where(eq(tenants.id, ctx.tenantId))
        .returning({ id: tenants.id });

      await logActivity(ctx.tenantId, ctx.userId, "User", "tenant.updated", "tenant", ctx.tenantId, input);

      return { success: !!updated };
    }),
});
