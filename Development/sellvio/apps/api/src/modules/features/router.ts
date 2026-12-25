import { z } from "zod";
import { eq, and } from "drizzle-orm";
import { router, protectedProcedure, superAdminProcedure } from "../../lib/trpc";
import { featureFlags, tenantFeatureOverrides } from "@repo/db/schema";
import {
  getTenantFeatures,
  hasFeature,
  seedFeatureFlags,
} from "../../lib/feature-flags";

export const featuresRouter = router({
  // Seller: get their own feature access
  myFeatures: protectedProcedure.query(async ({ ctx }) => {
    const tenant = await ctx.db.query.tenants.findFirst({
      where: (t, { eq: e }) => e(t.id, ctx.tenantId),
    });
    return getTenantFeatures(ctx.tenantId, tenant?.plan || "free");
  }),

  // Seller: check a specific feature
  check: protectedProcedure
    .input(z.object({ key: z.string() }))
    .query(async ({ ctx, input }) => {
      const tenant = await ctx.db.query.tenants.findFirst({
        where: (t, { eq: e }) => e(t.id, ctx.tenantId),
      });
      return {
        enabled: await hasFeature(
          ctx.tenantId,
          input.key,
          tenant?.plan || "free"
        ),
      };
    }),

  // Admin: list all feature flags
  list: superAdminProcedure.query(async ({ ctx }) => {
    return ctx.db
      .select()
      .from(featureFlags)
      .orderBy(featureFlags.category, featureFlags.name);
  }),

  // Admin: update a feature flag (plan access)
  update: superAdminProcedure
    .input(
      z.object({
        id: z.string(),
        freePlan: z.boolean().optional(),
        starterPlan: z.boolean().optional(),
        growthPlan: z.boolean().optional(),
        professionalPlan: z.boolean().optional(),
        isActive: z.boolean().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ...data } = input;
      const [result] = await ctx.db
        .update(featureFlags)
        .set(data)
        .where(eq(featureFlags.id, id))
        .returning();
      return result;
    }),

  // Admin: set tenant-specific override
  setOverride: superAdminProcedure
    .input(
      z.object({
        tenantId: z.string(),
        featureKey: z.string(),
        enabled: z.boolean(),
        customLimit: z.number().optional(),
        reason: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const existing = await ctx.db.query.tenantFeatureOverrides.findFirst({
        where: (o, { eq: e, and: a }) =>
          a(e(o.tenantId, input.tenantId), e(o.featureKey, input.featureKey)),
      });

      if (existing) {
        await ctx.db
          .update(tenantFeatureOverrides)
          .set({
            enabled: input.enabled,
            customLimit: input.customLimit,
            reason: input.reason,
          })
          .where(eq(tenantFeatureOverrides.id, existing.id));
      } else {
        await ctx.db.insert(tenantFeatureOverrides).values({
          tenantId: input.tenantId,
          featureKey: input.featureKey,
          enabled: input.enabled,
          customLimit: input.customLimit,
          reason: input.reason,
        });
      }
      return { success: true };
    }),

  // Admin: remove tenant override (revert to plan default)
  removeOverride: superAdminProcedure
    .input(z.object({ tenantId: z.string(), featureKey: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db
        .delete(tenantFeatureOverrides)
        .where(
          and(
            eq(tenantFeatureOverrides.tenantId, input.tenantId),
            eq(tenantFeatureOverrides.featureKey, input.featureKey)
          )
        );
      return { success: true };
    }),

  // Admin: get overrides for a tenant
  tenantOverrides: superAdminProcedure
    .input(z.object({ tenantId: z.string() }))
    .query(async ({ ctx, input }) => {
      return ctx.db.query.tenantFeatureOverrides.findMany({
        where: (o, { eq: e }) => e(o.tenantId, input.tenantId),
      });
    }),

  // Admin: seed default features
  seed: superAdminProcedure.mutation(async () => {
    await seedFeatureFlags();
    return { success: true };
  }),
});
