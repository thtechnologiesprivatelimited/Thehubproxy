import { z } from "zod";
import { eq, and, desc, asc, ilike, sql } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { router, protectedProcedure, permissionProcedure } from "../../lib/trpc";
import { products, skuMappings, variants } from "@repo/db/schema";
import { logActivity } from "../../lib/audit";
import {
  pushProductToAllChannels,
  deleteProductFromAllChannels,
} from "../../lib/sync-engine";

export const productsRouter = router({
  /** What is inside a bundle, plus how many of it can currently be sold. */
  components: permissionProcedure("products.view")
    .input(z.object({ productId: z.string() }))
    .query(async ({ ctx, input }) => {
      const { productComponents } = await import("@repo/db/schema");
      const { bundleSellable } = await import("../../lib/inventory-ops");

      const rows = await ctx.db
        .select({
          id: productComponents.id,
          componentProductId: productComponents.componentProductId,
          quantity: productComponents.quantity,
          name: products.name,
          sku: products.sku,
        })
        .from(productComponents)
        .innerJoin(products, eq(products.id, productComponents.componentProductId))
        .where(
          and(
            eq(productComponents.tenantId, ctx.tenantId),
            eq(productComponents.parentProductId, input.productId)
          )
        );

      return {
        components: rows,
        sellable: rows.length
          ? await bundleSellable(ctx.tenantId, input.productId)
          : null,
      };
    }),

  /**
   * Define what a bundle contains. Replaces the whole list.
   *
   * Refuses to nest. A bundle whose component is itself a bundle would need
   * recursive expansion everywhere stock moves, and one wrong depth silently
   * multiplies or loses stock — so depth is capped at one and the refusal says
   * why rather than quietly flattening.
   */
  setComponents: permissionProcedure("products.update")
    .input(
      z.object({
        productId: z.string(),
        components: z
          .array(
            z.object({
              componentProductId: z.string(),
              quantity: z.number().int().min(1).max(999),
            })
          )
          .max(50),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { productComponents } = await import("@repo/db/schema");

      const parent = await ctx.db.query.products.findFirst({
        where: (p, { eq: e, and: a }) =>
          a(e(p.id, input.productId), e(p.tenantId, ctx.tenantId)),
      });
      if (!parent) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Product not found" });
      }

      if (input.components.length > 0) {
        // Making this a bundle while something else already contains it would
        // create the nesting we refuse to walk.
        const usedElsewhere = await ctx.db
          .select({ id: productComponents.id })
          .from(productComponents)
          .where(
            and(
              eq(productComponents.tenantId, ctx.tenantId),
              eq(productComponents.componentProductId, input.productId)
            )
          )
          .limit(1);

        if (usedElsewhere.length > 0) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "This product is already inside another bundle, so it cannot become a bundle itself. Remove it from that bundle first.",
          });
        }
      }

      const seen = new Set<string>();
      for (const c of input.components) {
        if (c.componentProductId === input.productId) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "A bundle cannot contain itself.",
          });
        }
        if (seen.has(c.componentProductId)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "The same product is listed twice — use its quantity instead.",
          });
        }
        seen.add(c.componentProductId);

        const child = await ctx.db.query.products.findFirst({
          where: (p, { eq: e, and: a }) =>
            a(e(p.id, c.componentProductId), e(p.tenantId, ctx.tenantId)),
          columns: { id: true, name: true },
        });
        if (!child) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "One of the chosen products does not exist.",
          });
        }

        const childIsBundle = await ctx.db
          .select({ id: productComponents.id })
          .from(productComponents)
          .where(
            and(
              eq(productComponents.tenantId, ctx.tenantId),
              eq(productComponents.parentProductId, c.componentProductId)
            )
          )
          .limit(1);

        if (childIsBundle.length > 0) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `"${child.name}" is itself a bundle. Bundles cannot contain bundles — list its contents here directly.`,
          });
        }
      }

      await ctx.db
        .delete(productComponents)
        .where(
          and(
            eq(productComponents.tenantId, ctx.tenantId),
            eq(productComponents.parentProductId, input.productId)
          )
        );

      if (input.components.length > 0) {
        await ctx.db.insert(productComponents).values(
          input.components.map((c) => ({
            tenantId: ctx.tenantId,
            parentProductId: input.productId,
            componentProductId: c.componentProductId,
            quantity: c.quantity,
          }))
        );
      }

      const { bundleSellable } = await import("../../lib/inventory-ops");
      return {
        count: input.components.length,
        sellable: input.components.length
          ? await bundleSellable(ctx.tenantId, input.productId)
          : null,
      };
    }),

  list: protectedProcedure
    .input(
      z.object({
        page: z.number().min(1).default(1),
        pageSize: z.number().min(1).max(100).default(20),
        search: z.string().optional(),
        sortBy: z.enum(["name", "price", "createdAt", "sku"]).optional().default("createdAt"),
        sortOrder: z.enum(["asc", "desc"]).optional().default("desc"),
        category: z.string().optional(),
        brand: z.string().optional(),
        isActive: z.boolean().optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const { page, pageSize, search, sortBy, sortOrder, category, brand, isActive } = input;
      const offset = (page - 1) * pageSize;

      const conditions = [eq(products.tenantId, ctx.tenantId)];
      if (search) {
        conditions.push(ilike(products.name, `%${search}%`));
      }
      if (category) {
        conditions.push(eq(products.category, category));
      }
      if (brand) {
        conditions.push(eq(products.brand, brand));
      }
      if (isActive !== undefined) {
        conditions.push(eq(products.isActive, isActive));
      }

      const where = and(...conditions);

      // Build order by clause
      const sortColumn = {
        name: products.name,
        price: products.price,
        createdAt: products.createdAt,
        sku: products.sku,
      }[sortBy!];
      const orderFn = sortOrder === "asc" ? asc : desc;

      const [data, countResult] = await Promise.all([
        ctx.db
          .select()
          .from(products)
          .where(where)
          .orderBy(orderFn(sortColumn))
          .limit(pageSize)
          .offset(offset),
        ctx.db
          .select({ count: sql<number>`count(*)` })
          .from(products)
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

  getById: protectedProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      const result = await ctx.db
        .select()
        .from(products)
        .where(
          and(eq(products.id, input.id), eq(products.tenantId, ctx.tenantId))
        );
      const product = result[0] ?? null;
      if (!product) return null;

      const [productVariants, channelMappings] = await Promise.all([
        ctx.db
          .select()
          .from(variants)
          .where(eq(variants.productId, product.id)),
        ctx.db
          .select()
          .from(skuMappings)
          .where(eq(skuMappings.productId, product.id)),
      ]);

      return { ...product, variants: productVariants, channelMappings };
    }),

  create: permissionProcedure("products.create")
    .input(
      z.object({
        name: z.string().min(1),
        sku: z.string().min(1),
        description: z.string().optional(),
        shortDescription: z.string().optional(),
        price: z.string(),
        mrp: z.string().optional(),
        costPrice: z.string().optional(),
        gstRate: z.string().default("18"),
        hsnCode: z.string().optional(),
        weight: z.string().optional(),
        length: z.string().optional(),
        width: z.string().optional(),
        height: z.string().optional(),
        images: z.array(z.string()).optional(),
        category: z.string().optional(),
        subcategory: z.string().optional(),
        brand: z.string().optional(),
        barcode: z.string().optional(),
        tags: z.array(z.string()).optional(),
        attributes: z.record(z.string(), z.string()).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // Check product limit
      const { checkProductLimit } = await import("../../lib/plan-limits");
      const limitCheck = await checkProductLimit(ctx.tenantId);
      if (!limitCheck.allowed) {
        throw new TRPCError({ code: "FORBIDDEN", message: limitCheck.message || "Product limit reached" });
      }

      const result = await ctx.db
        .insert(products)
        .values({
          tenantId: ctx.tenantId,
          ...input,
        })
        .returning();

      await logActivity(ctx.tenantId, ctx.userId, "User", "product.created", "product", result[0]?.id);

      // Auto-push to all connected channels (fire-and-forget)
      const newProduct = result[0];
      if (newProduct) {
        pushProductToAllChannels(ctx.tenantId, newProduct.id, newProduct).catch(() => {});
      }

      return newProduct;
    }),

  update: protectedProcedure
    .input(
      z.object({
        id: z.string(),
        name: z.string().min(1).optional(),
        sku: z.string().min(1).optional(),
        description: z.string().optional(),
        shortDescription: z.string().optional(),
        price: z.string().optional(),
        mrp: z.string().optional(),
        costPrice: z.string().optional(),
        gstRate: z.string().optional(),
        hsnCode: z.string().optional(),
        weight: z.string().optional(),
        length: z.string().optional(),
        width: z.string().optional(),
        height: z.string().optional(),
        images: z.array(z.string()).optional(),
        category: z.string().optional(),
        subcategory: z.string().optional(),
        brand: z.string().optional(),
        barcode: z.string().optional(),
        isActive: z.boolean().optional(),
        tags: z.array(z.string()).optional(),
        attributes: z.record(z.string(), z.string()).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ...data } = input;
      const result = await ctx.db
        .update(products)
        .set(data)
        .where(
          and(eq(products.id, id), eq(products.tenantId, ctx.tenantId))
        )
        .returning();

      // Auto-push updates to all connected channels (fire-and-forget)
      const updated = result[0];
      if (updated) {
        pushProductToAllChannels(ctx.tenantId, updated.id, updated).catch(() => {});
      }

      return updated;
    }),

  delete: permissionProcedure("products.delete")
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      // Delete from all connected channels first (fire-and-forget)
      deleteProductFromAllChannels(ctx.tenantId, input.id).catch(() => {});

      await ctx.db
        .delete(products)
        .where(
          and(
            eq(products.id, input.id),
            eq(products.tenantId, ctx.tenantId)
          )
        );

      await logActivity(ctx.tenantId, ctx.userId, "User", "product.deleted", "product", input.id);

      return { success: true };
    }),

  // Manual push to all connected channels
  pushToChannels: protectedProcedure
    .input(z.object({ productId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const product = await ctx.db.query.products.findFirst({
        where: (p, { eq: e, and: a }) =>
          a(e(p.id, input.productId), e(p.tenantId, ctx.tenantId)),
      });
      if (!product) throw new TRPCError({ code: "NOT_FOUND" });

      const results = await pushProductToAllChannels(
        ctx.tenantId,
        product.id,
        product
      );
      return results;
    }),

  count: protectedProcedure.query(async ({ ctx }) => {
    const result = await ctx.db
      .select({ count: sql<number>`count(*)::int` })
      .from(products)
      .where(eq(products.tenantId, ctx.tenantId));
    return result[0]?.count ?? 0;
  }),

  // Bulk update prices for multiple products
  bulkUpdatePrices: protectedProcedure
    .input(
      z.object({
        updates: z
          .array(
            z.object({
              productId: z.string(),
              price: z.string().optional(),
              mrp: z.string().optional(),
              costPrice: z.string().optional(),
            })
          )
          .min(1)
          .max(100),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const results: Array<{
        productId: string;
        success: boolean;
        error?: string;
      }> = [];

      for (const update of input.updates) {
        try {
          const data: Record<string, string> = {};
          if (update.price !== undefined) data.price = update.price;
          if (update.mrp !== undefined) data.mrp = update.mrp;
          if (update.costPrice !== undefined) data.costPrice = update.costPrice;

          if (Object.keys(data).length > 0) {
            await ctx.db
              .update(products)
              .set(data)
              .where(
                and(
                  eq(products.id, update.productId),
                  eq(products.tenantId, ctx.tenantId)
                )
              );
          }

          results.push({ productId: update.productId, success: true });
        } catch (err) {
          results.push({
            productId: update.productId,
            success: false,
            error: err instanceof Error ? err.message : "Failed",
          });
        }
      }

      return {
        total: input.updates.length,
        success: results.filter((r) => r.success).length,
        failed: results.filter((r) => !r.success).length,
        results,
      };
    }),

  // Image management
  uploadImage: protectedProcedure
    .input(
      z.object({
        productId: z.string(),
        imageData: z.string(), // base64 data URL
      })
    )
    .mutation(async ({ ctx, input }) => {
      // Validate size (~2MB max for base64)
      if (input.imageData.length > 3_000_000) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Image too large (max 2MB)" });
      }

      const product = await ctx.db.query.products.findFirst({
        where: (p, { eq: e, and: a }) => a(e(p.id, input.productId), e(p.tenantId, ctx.tenantId)),
      });
      if (!product) throw new TRPCError({ code: "NOT_FOUND" });

      const currentImages = (product.images || []) as string[];
      if (currentImages.length >= 10) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Max 10 images per product" });
      }

      const updatedImages = [...currentImages, input.imageData];
      await ctx.db
        .update(products)
        .set({ images: updatedImages })
        .where(eq(products.id, input.productId));

      return { images: updatedImages };
    }),

  removeImage: protectedProcedure
    .input(
      z.object({
        productId: z.string(),
        imageIndex: z.number().min(0),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const product = await ctx.db.query.products.findFirst({
        where: (p, { eq: e, and: a }) => a(e(p.id, input.productId), e(p.tenantId, ctx.tenantId)),
      });
      if (!product) throw new TRPCError({ code: "NOT_FOUND" });

      const currentImages = [...((product.images || []) as string[])];
      currentImages.splice(input.imageIndex, 1);
      await ctx.db
        .update(products)
        .set({ images: currentImages })
        .where(eq(products.id, input.productId));

      return { images: currentImages };
    }),

  reorderImages: protectedProcedure
    .input(
      z.object({
        productId: z.string(),
        images: z.array(z.string()),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await ctx.db
        .update(products)
        .set({ images: input.images })
        .where(and(eq(products.id, input.productId), eq(products.tenantId, ctx.tenantId)));
      return { images: input.images };
    }),

  // Variant CRUD
  createVariant: protectedProcedure
    .input(
      z.object({
        productId: z.string(),
        name: z.string(),
        sku: z.string().optional(),
        price: z.string().optional(),
        mrp: z.string().optional(),
        costPrice: z.string().optional(),
        weight: z.string().optional(),
        attributes: z.record(z.string(), z.string()).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { productId, attributes, ...data } = input;
      const result = await ctx.db
        .insert(variants)
        .values({
          ...data,
          tenantId: ctx.tenantId,
          productId,
          ...(attributes !== undefined ? { attributes } : {}),
        })
        .returning();
      return result[0];
    }),

  updateVariant: protectedProcedure
    .input(
      z.object({
        id: z.string(),
        name: z.string().optional(),
        sku: z.string().optional(),
        price: z.string().optional(),
        mrp: z.string().optional(),
        costPrice: z.string().optional(),
        weight: z.string().optional(),
        attributes: z.record(z.string(), z.string()).optional(),
        isActive: z.boolean().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, attributes, ...data } = input;
      const result = await ctx.db
        .update(variants)
        .set({
          ...data,
          ...(attributes !== undefined ? { attributes } : {}),
        })
        .where(and(eq(variants.id, id), eq(variants.tenantId, ctx.tenantId)))
        .returning();
      return result[0];
    }),

  deleteVariant: protectedProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db
        .delete(variants)
        .where(and(eq(variants.id, input.id), eq(variants.tenantId, ctx.tenantId)));
      return { success: true };
    }),

  // Toggle active status
  toggleActive: protectedProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const product = await ctx.db.query.products.findFirst({
        where: (p, { eq: e, and: a }) => a(e(p.id, input.id), e(p.tenantId, ctx.tenantId)),
      });
      if (!product) throw new TRPCError({ code: "NOT_FOUND" });

      const [result] = await ctx.db
        .update(products)
        .set({ isActive: !product.isActive })
        .where(eq(products.id, input.id))
        .returning();
      return result;
    }),

  // Duplicate a product
  duplicate: protectedProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const product = await ctx.db.query.products.findFirst({
        where: (p, { eq: e, and: a }) => a(e(p.id, input.id), e(p.tenantId, ctx.tenantId)),
      });
      if (!product) throw new TRPCError({ code: "NOT_FOUND" });

      const {
        id,
        createdAt,
        updatedAt,
        shopifyProductId,
        amazonAsin,
        flipkartListingId,
        meeshoProductId,
        ondcItemId,
        barcode,
        ...rest
      } = product;
      const [newProduct] = await ctx.db
        .insert(products)
        .values({
          ...rest,
          name: `Copy of ${product.name}`,
          sku: `${product.sku}-COPY-${Date.now().toString(36)}`,
        })
        .returning();

      return newProduct;
    }),

  // Filter dropdown data
  categories: protectedProcedure.query(async ({ ctx }) => {
    const result = await ctx.db
      .selectDistinct({ category: products.category })
      .from(products)
      .where(and(eq(products.tenantId, ctx.tenantId), sql`${products.category} IS NOT NULL`));
    return result.map((r) => r.category).filter(Boolean);
  }),

  brands: protectedProcedure.query(async ({ ctx }) => {
    const result = await ctx.db
      .selectDistinct({ brand: products.brand })
      .from(products)
      .where(and(eq(products.tenantId, ctx.tenantId), sql`${products.brand} IS NOT NULL`));
    return result.map((r) => r.brand).filter(Boolean);
  }),
});
