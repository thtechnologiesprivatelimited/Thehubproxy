import { router, protectedProcedure } from "../../lib/trpc";
import { getPermissions, type UserRole } from "../../lib/permissions";

export const authRouter = router({
  me: protectedProcedure.query(async ({ ctx }) => {
    const user = await ctx.db.query.users.findFirst({
      where: (users, { eq }) => eq(users.id, ctx.userId),
    });
    const tenant = await ctx.db.query.tenants.findFirst({
      where: (tenants, { eq }) => eq(tenants.id, ctx.tenantId),
    });
    return { user: user ?? null, tenant: tenant ?? null };
  }),

  permissions: protectedProcedure.query(async ({ ctx }) => {
    const role = (ctx.userRole as UserRole) || "staff";
    return {
      role,
      permissions: getPermissions(role),
    };
  }),
});
