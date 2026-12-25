import { Hono } from "hono";
import { getDb } from "../../lib/db";
import {
  invoices,
  purchaseOrders,
  purchaseOrderItems,
} from "@repo/db/schema";
import { eq, and, gte, lte } from "drizzle-orm";
import { tallyAdapter } from "./adapter";

const tally = new Hono();

/**
 * Export sales invoices as Tally-compatible XML.
 * Query params: tenantId (required), from (optional ISO date), to (optional ISO date)
 */
tally.get("/export/sales", async (c) => {
  const from = c.req.query("from");
  const to = c.req.query("to");
  const tenantId = c.req.query("tenantId");

  if (!tenantId) return c.json({ error: "tenantId required" }, 400);

  const db = getDb();
  const conditions = [eq(invoices.tenantId, tenantId)];
  if (from) conditions.push(gte(invoices.createdAt, new Date(from)));
  if (to) conditions.push(lte(invoices.createdAt, new Date(to)));

  const invoiceList = await db
    .select()
    .from(invoices)
    .where(and(...conditions));

  // For each invoice, fetch the associated order to get customer name
  const xmlData = await Promise.all(
    invoiceList.map(async (inv) => {
      const order = await db.query.orders.findFirst({
        where: (o, { eq: e }) => e(o.id, inv.orderId),
        columns: { customerName: true },
      });

      const itemsList = (inv.items as Array<{
        name: string;
        sku: string;
        quantity: number;
        unitPrice: number;
        hsnCode: string;
        gstRate: number;
        totalPrice: number;
      }>) || [];

      return {
        invoiceNumber: inv.invoiceNumber,
        date: inv.invoiceDate,
        customerName: order?.customerName || "Cash Customer",
        items: itemsList.map((li) => ({
          name: li.name || "Item",
          quantity: li.quantity || 1,
          rate: li.unitPrice || 0,
          amount: li.totalPrice || 0,
          gstRate: li.gstRate || 18,
        })),
        totalAmount: parseFloat(inv.totalAmount || "0"),
        cgst: parseFloat(inv.cgst || "0"),
        sgst: parseFloat(inv.sgst || "0"),
        igst: parseFloat(inv.igst || "0"),
      };
    })
  );

  const xml = tallyAdapter.generateSalesXml(xmlData);

  return new Response(xml, {
    headers: {
      "Content-Type": "application/xml",
      "Content-Disposition": `attachment; filename="tally-sales-${from || "all"}.xml"`,
    },
  });
});

/**
 * Export purchase orders as Tally-compatible XML.
 * Query params: tenantId (required)
 */
tally.get("/export/purchases", async (c) => {
  const tenantId = c.req.query("tenantId");
  if (!tenantId) return c.json({ error: "tenantId required" }, 400);

  const db = getDb();
  const pos = await db
    .select()
    .from(purchaseOrders)
    .where(eq(purchaseOrders.tenantId, tenantId));

  const posWithItems = await Promise.all(
    pos.map(async (po) => {
      const items = await db
        .select()
        .from(purchaseOrderItems)
        .where(eq(purchaseOrderItems.purchaseOrderId, po.id));
      return { ...po, items };
    })
  );

  const xmlData = posWithItems.map((po) => ({
    poNumber: po.poNumber,
    date: po.createdAt,
    supplierName: po.supplierName,
    items: po.items.map((item) => ({
      name: item.name,
      quantity: item.quantity,
      rate: parseFloat(item.unitCost || "0"),
      amount: parseFloat(item.totalCost || "0"),
    })),
    totalAmount: parseFloat(po.totalAmount || "0"),
  }));

  const xml = tallyAdapter.generatePurchaseXml(xmlData);

  return new Response(xml, {
    headers: {
      "Content-Type": "application/xml",
      "Content-Disposition": `attachment; filename="tally-purchases.xml"`,
    },
  });
});

export { tally as tallyRoutes };
