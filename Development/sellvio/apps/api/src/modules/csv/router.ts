import { z } from "zod";
import { eq, and, desc, sql } from "drizzle-orm";
import { router, permissionProcedure } from "../../lib/trpc";
import { products, orders } from "@repo/db/schema";

export const csvRouter = router({
  // Export products as CSV data
  exportProducts: permissionProcedure("products.view")
    .input(z.object({
      format: z.enum(["csv", "json"]).default("csv"),
    }))
    .query(async ({ ctx, input }) => {
      const data = await ctx.db.select({
        name: products.name,
        sku: products.sku,
        price: products.price,
        mrp: products.mrp,
        costPrice: products.costPrice,
        gstRate: products.gstRate,
        hsnCode: products.hsnCode,
        category: products.category,
        brand: products.brand,
        weight: products.weight,
        barcode: products.barcode,
        isActive: products.isActive,
      })
      .from(products)
      .where(eq(products.tenantId, ctx.tenantId))
      .orderBy(desc(products.createdAt));

      if (input.format === "json") return { data, format: "json" as const };

      // Convert to CSV
      const headers = ["Name", "SKU", "Price", "MRP", "Cost Price", "GST Rate", "HSN Code", "Category", "Brand", "Weight (kg)", "Barcode", "Active"];
      const rows = data.map(p => [
        escapeCsv(p.name),
        escapeCsv(p.sku),
        p.price || "",
        p.mrp || "",
        p.costPrice || "",
        p.gstRate || "",
        escapeCsv(p.hsnCode || ""),
        escapeCsv(p.category || ""),
        escapeCsv(p.brand || ""),
        p.weight || "",
        escapeCsv(p.barcode || ""),
        p.isActive ? "Yes" : "No",
      ].join(","));

      const csv = [headers.join(","), ...rows].join("\n");
      return { data: csv, format: "csv" as const, count: data.length };
    }),

  // Import products from CSV data
  importProducts: permissionProcedure("products.create")
    .input(z.object({
      csvData: z.string(),
      skipFirstRow: z.boolean().default(true), // skip header
    }))
    .mutation(async ({ ctx, input }) => {
      const lines = input.csvData.split("\n").filter(l => l.trim());
      const dataLines = input.skipFirstRow ? lines.slice(1) : lines;

      let created = 0;
      let updated = 0;
      let errors = 0;
      const errorDetails: string[] = [];

      for (let i = 0; i < dataLines.length; i++) {
        try {
          const cols = parseCsvLine(dataLines[i]!);
          if (cols.length < 2) { errors++; errorDetails.push(`Row ${i + 1}: insufficient columns`); continue; }

          const name = cols[0]?.trim();
          const sku = cols[1]?.trim();
          if (!name || !sku) { errors++; errorDetails.push(`Row ${i + 1}: missing name or SKU`); continue; }

          const productData = {
            name,
            sku,
            price: cols[2]?.trim() || "0",
            mrp: cols[3]?.trim() || null,
            costPrice: cols[4]?.trim() || null,
            gstRate: cols[5]?.trim() || "18",
            hsnCode: cols[6]?.trim() || null,
            category: cols[7]?.trim() || null,
            brand: cols[8]?.trim() || null,
            weight: cols[9]?.trim() || null,
            barcode: cols[10]?.trim() || null,
            isActive: cols[11]?.trim()?.toLowerCase() !== "no",
          };

          // Check if product exists by SKU
          const existing = await ctx.db.query.products.findFirst({
            where: (p, { eq: e, and: a }) => a(e(p.tenantId, ctx.tenantId), e(p.sku, sku)),
          });

          if (existing) {
            await ctx.db.update(products).set(productData).where(eq(products.id, existing.id));
            updated++;
          } else {
            await ctx.db.insert(products).values({ tenantId: ctx.tenantId, ...productData });
            created++;
          }
        } catch (err) {
          errors++;
          errorDetails.push(`Row ${i + 1}: ${err instanceof Error ? err.message : "Unknown error"}`);
        }
      }

      return { created, updated, errors, total: dataLines.length, errorDetails: errorDetails.slice(0, 10) };
    }),

  // Export orders as CSV
  exportOrders: permissionProcedure("data.export")
    .input(z.object({
      status: z.string().optional(),
      fromDate: z.string().optional(),
      toDate: z.string().optional(),
    }))
    .query(async ({ ctx, input }) => {
      const conditions = [eq(orders.tenantId, ctx.tenantId)];
      if (input.status) conditions.push(eq(orders.status, input.status as any));
      if (input.fromDate) conditions.push(sql`${orders.orderedAt} >= ${new Date(input.fromDate)}`);
      if (input.toDate) conditions.push(sql`${orders.orderedAt} <= ${new Date(input.toDate)}`);

      const data = await ctx.db.select({
        orderNumber: orders.orderNumber,
        channel: orders.channel,
        status: orders.status,
        customerName: orders.customerName,
        customerPhone: orders.customerPhone,
        customerEmail: orders.customerEmail,
        shippingCity: orders.shippingCity,
        shippingState: orders.shippingState,
        shippingPincode: orders.shippingPincode,
        subtotal: orders.subtotal,
        shippingCharge: orders.shippingCharge,
        totalAmount: orders.totalAmount,
        paymentStatus: orders.paymentStatus,
        paymentMethod: orders.paymentMethod,
        isCod: orders.isCod,
        trackingNumber: orders.trackingNumber,
        courierName: orders.courierName,
        orderedAt: orders.orderedAt,
      })
      .from(orders)
      .where(and(...conditions))
      .orderBy(desc(orders.orderedAt));

      const headers = ["Order #", "Channel", "Status", "Customer", "Phone", "Email", "City", "State", "Pincode", "Subtotal", "Shipping", "Total", "Payment Status", "Payment Method", "COD", "Tracking #", "Courier", "Order Date"];
      const rows = data.map(o => [
        escapeCsv(o.orderNumber),
        o.channel,
        o.status,
        escapeCsv(o.customerName),
        o.customerPhone || "",
        o.customerEmail || "",
        o.shippingCity || "",
        o.shippingState || "",
        o.shippingPincode || "",
        o.subtotal,
        o.shippingCharge || "0",
        o.totalAmount,
        o.paymentStatus,
        o.paymentMethod || "",
        o.isCod ? "Yes" : "No",
        o.trackingNumber || "",
        o.courierName || "",
        o.orderedAt?.toISOString().split("T")[0] || "",
      ].join(","));

      const csv = [headers.join(","), ...rows].join("\n");
      return { data: csv, format: "csv" as const, count: data.length };
    }),

  /**
   * Import orders from a marketplace export.
   *
   * The route for every marketplace that will not give a small platform API
   * access — which today is most of them.
   */
  importOrders: permissionProcedure("orders.create")
    .input(
      z.object({
        channel: z.string().min(1).max(30),
        csvData: z.string().min(1),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { importOrdersCsv } = await import("./order-import-service");
      try {
        return await importOrdersCsv(
          ctx.db,
          ctx.tenantId,
          input.channel.toLowerCase(),
          input.csvData
        );
      } catch (err) {
        throw new Error(
          err instanceof Error ? err.message : "Could not read that file"
        );
      }
    }),
});

function escapeCsv(value: string): string {
  if (value.includes(",") || value.includes('"') || value.includes("\n")) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i]!;
    if (char === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === "," && !inQuotes) {
      result.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  result.push(current);
  return result;
}
