import { z } from "zod";
import { eq, and, desc, sql } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { router, permissionProcedure } from "../../lib/trpc";
import { inventory, inventoryLogs, products, warehouses } from "@repo/db/schema";
import { pushInventoryToAllChannels } from "../../lib/sync-engine";

export const inventoryRouter = router({
  list: permissionProcedure("inventory.view")
    .input(
      z.object({
        page: z.number().min(1).default(1),
        pageSize: z.number().min(1).max(100).default(20),
        warehouseId: z.string().optional(),
        lowStock: z.boolean().optional(),
        stockType: z.enum(["good", "bad", "quarantine"]).optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      const { page, pageSize, warehouseId, lowStock, stockType } = input;
      const offset = (page - 1) * pageSize;

      const conditions = [eq(inventory.tenantId, ctx.tenantId)];
      if (warehouseId) {
        conditions.push(eq(inventory.warehouseId, warehouseId));
      }
      if (lowStock) {
        conditions.push(
          sql`${inventory.quantity} <= ${inventory.lowStockThreshold}`
        );
      }
      if (stockType) {
        conditions.push(eq(inventory.stockType, stockType));
      }

      const where = and(...conditions);

      const [data, countResult] = await Promise.all([
        ctx.db
          .select({
            inventory,
            productName: products.name,
            productSku: products.sku,
            warehouseName: warehouses.name,
          })
          .from(inventory)
          .innerJoin(products, eq(inventory.productId, products.id))
          .innerJoin(warehouses, eq(inventory.warehouseId, warehouses.id))
          .where(where)
          .orderBy(desc(inventory.updatedAt))
          .limit(pageSize)
          .offset(offset),
        ctx.db
          .select({ count: sql<number>`count(*)` })
          .from(inventory)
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

  updateStock: permissionProcedure("inventory.update")
    .input(
      z.object({
        productId: z.string(),
        warehouseId: z.string(),
        quantity: z.number().min(0),
        reason: z.string(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const existing = await ctx.db
        .select()
        .from(inventory)
        .where(
          and(
            eq(inventory.tenantId, ctx.tenantId),
            eq(inventory.productId, input.productId),
            eq(inventory.warehouseId, input.warehouseId)
          )
        );

      const previousQuantity = existing[0]?.quantity ?? 0;
      const change = input.quantity - previousQuantity;

      let result;
      const existingRecord = existing[0];
      if (existingRecord) {
        [result] = await ctx.db
          .update(inventory)
          .set({ quantity: input.quantity })
          .where(eq(inventory.id, existingRecord.id))
          .returning();
      } else {
        [result] = await ctx.db
          .insert(inventory)
          .values({
            tenantId: ctx.tenantId,
            productId: input.productId,
            warehouseId: input.warehouseId,
            quantity: input.quantity,
          })
          .returning();
      }

      // Log the change
      await ctx.db.insert(inventoryLogs).values({
        tenantId: ctx.tenantId,
        productId: input.productId,
        warehouseId: input.warehouseId,
        previousQuantity,
        newQuantity: input.quantity,
        change,
        reason: input.reason,
      });

      // Auto-push updated stock to all connected channels (fire-and-forget)
      const product = await ctx.db.query.products.findFirst({
        where: (p, { eq: e }) => e(p.id, input.productId),
      });
      if (product) {
        pushInventoryToAllChannels(
          ctx.tenantId,
          product.id,
          product.sku,
          input.quantity
        ).catch(() => {});
      }

      return result;
    }),

  lowStockCount: permissionProcedure("inventory.view").query(async ({ ctx }) => {
    const result = await ctx.db
      .select({ count: sql<number>`count(*)` })
      .from(inventory)
      .where(
        and(
          eq(inventory.tenantId, ctx.tenantId),
          sql`${inventory.quantity} <= ${inventory.lowStockThreshold}`
        )
      );
    return Number(result[0]?.count ?? 0);
  }),

  // Get stock breakdown by warehouse for a product
  byWarehouse: permissionProcedure("inventory.view")
    .input(z.object({ productId: z.string() }))
    .query(async ({ ctx, input }) => {
      const data = await ctx.db
        .select({
          warehouseId: inventory.warehouseId,
          warehouseName: warehouses.name,
          quantity: inventory.quantity,
          reserved: inventory.reservedQuantity,
          buffer: inventory.bufferQuantity,
        })
        .from(inventory)
        .innerJoin(warehouses, eq(inventory.warehouseId, warehouses.id))
        .where(
          and(
            eq(inventory.tenantId, ctx.tenantId),
            eq(inventory.productId, input.productId)
          )
        )
        .orderBy(warehouses.name);
      return data;
    }),

  // Transfer stock between warehouses
  transfer: permissionProcedure("inventory.transfer")
    .input(
      z.object({
        fromWarehouseId: z.string(),
        toWarehouseId: z.string(),
        productId: z.string(),
        quantity: z.number().min(1),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { fromWarehouseId, toWarehouseId, productId, quantity } = input;

      if (fromWarehouseId === toWarehouseId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Source and destination warehouses must be different",
        });
      }

      // Get source inventory
      const sourceRows = await ctx.db
        .select()
        .from(inventory)
        .where(
          and(
            eq(inventory.tenantId, ctx.tenantId),
            eq(inventory.productId, productId),
            eq(inventory.warehouseId, fromWarehouseId)
          )
        );

      const source = sourceRows[0];
      if (!source || source.quantity < quantity) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Insufficient stock. Available: ${source?.quantity ?? 0}`,
        });
      }

      // Decrement source
      await ctx.db
        .update(inventory)
        .set({ quantity: source.quantity - quantity })
        .where(eq(inventory.id, source.id));

      // Increment or create destination
      const destRows = await ctx.db
        .select()
        .from(inventory)
        .where(
          and(
            eq(inventory.tenantId, ctx.tenantId),
            eq(inventory.productId, productId),
            eq(inventory.warehouseId, toWarehouseId)
          )
        );

      const dest = destRows[0];
      if (dest) {
        await ctx.db
          .update(inventory)
          .set({ quantity: dest.quantity + quantity })
          .where(eq(inventory.id, dest.id));
      } else {
        await ctx.db.insert(inventory).values({
          tenantId: ctx.tenantId,
          productId,
          warehouseId: toWarehouseId,
          quantity,
        });
      }

      // Log both changes
      await ctx.db.insert(inventoryLogs).values([
        {
          tenantId: ctx.tenantId,
          productId,
          warehouseId: fromWarehouseId,
          previousQuantity: source.quantity,
          newQuantity: source.quantity - quantity,
          change: -quantity,
          reason: "Stock transfer out",
          referenceType: "transfer",
          referenceId: toWarehouseId,
        },
        {
          tenantId: ctx.tenantId,
          productId,
          warehouseId: toWarehouseId,
          previousQuantity: dest?.quantity ?? 0,
          newQuantity: (dest?.quantity ?? 0) + quantity,
          change: quantity,
          reason: "Stock transfer in",
          referenceType: "transfer",
          referenceId: fromWarehouseId,
        },
      ]);

      // Push updated total stock to all channels (fire-and-forget)
      // Total across all warehouses is what matters to marketplaces
      const product = await ctx.db.query.products.findFirst({
        where: (p, { eq: e }) => e(p.id, productId),
      });
      if (product) {
        const allInv = await ctx.db
          .select({ qty: inventory.quantity })
          .from(inventory)
          .where(
            and(
              eq(inventory.tenantId, ctx.tenantId),
              eq(inventory.productId, productId)
            )
          );
        const totalQty = allInv.reduce((sum, i) => sum + i.qty, 0);
        pushInventoryToAllChannels(ctx.tenantId, product.id, product.sku, totalQty).catch(() => {});
      }

      return { success: true };
    }),

  // Bulk update stock levels for multiple products
  bulkUpdateStock: permissionProcedure("inventory.update")
    .input(
      z.object({
        updates: z
          .array(
            z.object({
              productId: z.string(),
              warehouseId: z.string(),
              quantity: z.number().min(0),
            })
          )
          .min(1)
          .max(100),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const results: Array<{
        productId: string;
        warehouseId: string;
        success: boolean;
        error?: string;
      }> = [];

      for (const update of input.updates) {
        try {
          const existing = await ctx.db
            .select()
            .from(inventory)
            .where(
              and(
                eq(inventory.tenantId, ctx.tenantId),
                eq(inventory.productId, update.productId),
                eq(inventory.warehouseId, update.warehouseId)
              )
            );

          const previousQuantity = existing[0]?.quantity ?? 0;
          const change = update.quantity - previousQuantity;

          if (existing[0]) {
            await ctx.db
              .update(inventory)
              .set({ quantity: update.quantity })
              .where(eq(inventory.id, existing[0].id));
          } else {
            await ctx.db.insert(inventory).values({
              tenantId: ctx.tenantId,
              productId: update.productId,
              warehouseId: update.warehouseId,
              quantity: update.quantity,
            });
          }

          await ctx.db.insert(inventoryLogs).values({
            tenantId: ctx.tenantId,
            productId: update.productId,
            warehouseId: update.warehouseId,
            previousQuantity,
            newQuantity: update.quantity,
            change,
            reason: "Bulk stock update",
          });

          results.push({
            productId: update.productId,
            warehouseId: update.warehouseId,
            success: true,
          });
        } catch (err) {
          results.push({
            productId: update.productId,
            warehouseId: update.warehouseId,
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

  /** Resolve a scanned code to a product, with its count at this location. */
  scanLookup: permissionProcedure("inventory.view")
    .input(z.object({ code: z.string().min(1), warehouseId: z.string().optional() }))
    .query(async ({ ctx, input }) => {
      const { lookupScan } = await import("./scan");
      return lookupScan(ctx.db, ctx.tenantId, input.code, input.warehouseId);
    }),

  /** Commit a receiving run. The whole session is one auditable event. */
  receiveScan: permissionProcedure("inventory.update")
    .input(
      z.object({
        warehouseId: z.string(),
        lines: z
          .array(
            z.object({
              productId: z.string(),
              quantity: z.number().int().positive().max(100000),
            })
          )
          .min(1)
          .max(500),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { receiveStock } = await import("./scan");
      return receiveStock(ctx.db, ctx.tenantId, input.warehouseId, input.lines);
    }),

  /** Reverse a receiving run. Mis-scans are normal; being unable to undo is not. */
  undoReceive: permissionProcedure("inventory.update")
    .input(z.object({ sessionId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const { undoReceive } = await import("./scan");
      return undoReceive(ctx.db, ctx.tenantId, input.sessionId);
    }),

  /** Attach a scanned barcode to a product that has none. */
  linkBarcode: permissionProcedure("products.update")
    .input(z.object({ productId: z.string(), barcode: z.string().min(3) }))
    .mutation(async ({ ctx, input }) => {
      const { linkBarcode } = await import("./scan");
      return linkBarcode(ctx.db, ctx.tenantId, input.productId, input.barcode);
    }),

  /** What a physical count disagrees with. Shown before anything is written. */
  stocktakeVariance: permissionProcedure("inventory.view")
    .input(
      z.object({
        warehouseId: z.string(),
        lines: z
          .array(
            z.object({
              productId: z.string(),
              counted: z.number().int().min(0).max(1000000),
            })
          )
          .min(1)
          .max(1000),
      })
    )
    .query(async ({ ctx, input }) => {
      const { stocktakeVariance } = await import("./scan");
      return stocktakeVariance(ctx.db, ctx.tenantId, input.warehouseId, input.lines);
    }),

  /** Apply the corrections the seller accepted after reviewing the variance. */
  applyStocktake: permissionProcedure("inventory.update")
    .input(
      z.object({
        warehouseId: z.string(),
        lines: z
          .array(
            z.object({
              productId: z.string(),
              counted: z.number().int().min(0).max(1000000),
            })
          )
          .min(1)
          .max(1000),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { applyStocktake } = await import("./scan");
      return applyStocktake(ctx.db, ctx.tenantId, input.warehouseId, input.lines);
    }),
});
