import { z } from "zod";
import { eq, and, desc, sql } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { router, protectedProcedure, ownerProcedure } from "../../lib/trpc";
import { warehouses } from "@repo/db/schema";

export const warehousesRouter = router({
  list: protectedProcedure.query(async ({ ctx }) => {
    return ctx.db
      .select()
      .from(warehouses)
      .where(eq(warehouses.tenantId, ctx.tenantId))
      .orderBy(desc(warehouses.createdAt));
  }),

  create: ownerProcedure
    .input(
      z.object({
        name: z.string().min(1),
        address: z.string().optional(),
        city: z.string().optional(),
        state: z.string().optional(),
        pincode: z.string().min(6).max(6),
        contactName: z.string().optional(),
        contactPhone: z.string().optional(),
        isDefault: z.boolean().default(false),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // Check warehouse limit
      const { checkWarehouseLimit } = await import("../../lib/plan-limits");
      const limitCheck = await checkWarehouseLimit(ctx.tenantId);
      if (!limitCheck.allowed) {
        throw new TRPCError({ code: "FORBIDDEN", message: limitCheck.message || "Warehouse limit reached" });
      }

      // If setting as default, unset other defaults
      if (input.isDefault) {
        await ctx.db
          .update(warehouses)
          .set({ isDefault: false })
          .where(eq(warehouses.tenantId, ctx.tenantId));
      }

      const result = await ctx.db
        .insert(warehouses)
        .values({
          tenantId: ctx.tenantId,
          ...input,
        })
        .returning();
      return result[0];
    }),

  update: ownerProcedure
    .input(
      z.object({
        id: z.string(),
        name: z.string().optional(),
        address: z.string().optional(),
        city: z.string().optional(),
        state: z.string().optional(),
        pincode: z.string().optional(),
        contactName: z.string().optional(),
        contactPhone: z.string().optional(),
        isDefault: z.boolean().optional(),
        isActive: z.boolean().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ...data } = input;

      if (data.isDefault) {
        await ctx.db
          .update(warehouses)
          .set({ isDefault: false })
          .where(eq(warehouses.tenantId, ctx.tenantId));
      }

      const result = await ctx.db
        .update(warehouses)
        .set(data)
        .where(
          and(eq(warehouses.id, id), eq(warehouses.tenantId, ctx.tenantId))
        )
        .returning();
      return result[0];
    }),

  count: protectedProcedure.query(async ({ ctx }) => {
    const result = await ctx.db
      .select({ count: sql<number>`count(*)::int` })
      .from(warehouses)
      .where(eq(warehouses.tenantId, ctx.tenantId));
    return result[0]?.count ?? 0;
  }),
});
