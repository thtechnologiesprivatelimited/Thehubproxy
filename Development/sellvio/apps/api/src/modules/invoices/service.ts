import { getDb } from "../../lib/db";
import { invoices, orders, orderItems } from "@repo/db/schema";
import { eq, sql, desc } from "drizzle-orm";

/**
 * A marketplace sale is two transactions, not one: the seller invoices the
 * marketplace, and the marketplace invoices the buyer. Generating a single
 * invoice only ever described half of it, which is why aggregators produce
 * both.
 */
export type InvoiceType = "supplier_to_reseller" | "reseller_to_customer";

export async function generateInvoice(
  orderId: string,
  tenantId: string,
  invoiceType: InvoiceType = "reseller_to_customer"
) {
  const db = getDb();

  // Get order
  const order = await db.query.orders.findFirst({
    where: (o, { eq: e, and: a }) => a(e(o.id, orderId), e(o.tenantId, tenantId)),
  });
  if (!order) throw new Error("Order not found");

  // Check if invoice already exists for this order
  const existing = await db.query.invoices.findFirst({
    where: (inv, { eq: e, and: a }) =>
      a(
        e(inv.orderId, orderId),
        e(inv.tenantId, tenantId),
        e(inv.invoiceType, invoiceType)
      ),
  });
  if (existing) return existing;

  // Get tenant for GST info and slug
  const tenant = await db.query.tenants.findFirst({
    where: (t, { eq: e }) => e(t.id, tenantId),
  });
  if (!tenant) throw new Error("Tenant not found");

  // Get order items (they already have gstRate and hsnCode)
  const items = await db
    .select()
    .from(orderItems)
    .where(eq(orderItems.orderId, orderId));

  // Determine if IGST or CGST+SGST based on seller vs buyer state.
  //
  // GST state logic:
  // - Both states known and different → IGST (inter-state)
  // - Both states known and same → CGST+SGST (intra-state)
  // - Both states unknown → assume CGST+SGST (intra-state, most common for small sellers)
  // - Buyer state known but seller state unknown → use IGST (safer for compliance;
  //   charging IGST when unsure avoids under-collection risk)
  const sellerState = (tenant.state || "").toLowerCase().trim();
  const buyerState = (order.shippingState || "").toLowerCase().trim();

  let isInterstate: boolean;
  if (sellerState === "" && buyerState === "") {
    // Neither state is known — default to intra-state (CGST+SGST)
    isInterstate = false;
  } else if (sellerState === "" && buyerState !== "") {
    // Seller state not configured but buyer state is known — use IGST to be safe
    console.warn(
      `[Invoice] Tenant ${tenantId} has no state configured. Defaulting to IGST for compliance safety (buyer state: ${buyerState}).`
    );
    isInterstate = true;
  } else {
    // Both known (or only seller known with no buyer) — compare directly
    isInterstate = sellerState !== "" && buyerState !== "" && sellerState !== buyerState;
  }

  // Calculate GST for each item
  let totalCgst = 0;
  let totalSgst = 0;
  let totalIgst = 0;
  let subtotal = 0;

  const invoiceItems = items.map((item) => {
    const gstRate = item.gstRate ? parseFloat(item.gstRate) : 18;
    const hsnCode = item.hsnCode || "";
    const itemTotal = parseFloat(item.totalPrice);
    // Extract taxable amount from GST-inclusive price
    const taxableAmount = itemTotal / (1 + gstRate / 100);
    const gstAmount = itemTotal - taxableAmount;

    subtotal += taxableAmount;

    if (isInterstate) {
      totalIgst += gstAmount;
    } else {
      totalCgst += gstAmount / 2;
      totalSgst += gstAmount / 2;
    }

    return {
      name: item.name,
      sku: item.sku,
      quantity: item.quantity,
      unitPrice: parseFloat(item.unitPrice),
      hsnCode,
      gstRate,
      totalPrice: itemTotal,
    };
  });

  const totalGst = totalCgst + totalSgst + totalIgst;
  const totalAmount = subtotal + totalGst;

  // Generate invoice number: INV-{TENANT_SLUG}-{YYYYMM}-{SEQUENCE}
  const now = new Date();
  const yearMonth = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}`;
  const slug = tenant.slug || "SEL";

  // Get next sequence number for this tenant
  const lastInvoice = await db
    .select({ invoiceNumber: invoices.invoiceNumber })
    .from(invoices)
    .where(eq(invoices.tenantId, tenantId))
    .orderBy(desc(invoices.createdAt))
    .limit(1);

  let sequence = 1;
  if (lastInvoice[0]?.invoiceNumber) {
    const parts = lastInvoice[0].invoiceNumber.split("-");
    const lastSeq = parseInt(parts[parts.length - 1] || "0", 10);
    if (!isNaN(lastSeq)) {
      sequence = lastSeq + 1;
    }
  }

  const invoiceNumber = `INV-${slug.toUpperCase()}-${yearMonth}-${String(sequence).padStart(4, "0")}`;

  // Insert invoice
  const [invoice] = await db
    .insert(invoices)
    .values({
      tenantId,
      orderId,
      invoiceNumber,
      invoiceType,
      invoiceDate: now,
      subtotal: subtotal.toFixed(2),
      cgst: totalCgst.toFixed(2),
      sgst: totalSgst.toFixed(2),
      igst: totalIgst.toFixed(2),
      totalGst: totalGst.toFixed(2),
      totalAmount: totalAmount.toFixed(2),
      sellerGstin: tenant.gstNumber || null,
      buyerGstin: null, // B2C typically
      placeOfSupply: order.shippingState || null,
      items: invoiceItems,
    })
    .returning();

  // Update order with invoice number
  await db
    .update(orders)
    .set({ invoiceNumber })
    .where(eq(orders.id, orderId));

  return invoice;
}

export async function getInvoiceByOrder(orderId: string, tenantId: string) {
  const db = getDb();
  return db.query.invoices.findFirst({
    where: (inv, { eq: e, and: a }) =>
      a(e(inv.orderId, orderId), e(inv.tenantId, tenantId)),
  });
}

export async function listInvoices(
  tenantId: string,
  page: number = 1,
  pageSize: number = 20
) {
  const db = getDb();
  const offset = (page - 1) * pageSize;

  const [data, countResult] = await Promise.all([
    db
      .select()
      .from(invoices)
      .where(eq(invoices.tenantId, tenantId))
      .orderBy(desc(invoices.createdAt))
      .limit(pageSize)
      .offset(offset),
    db
      .select({ count: sql<number>`count(*)` })
      .from(invoices)
      .where(eq(invoices.tenantId, tenantId)),
  ]);

  return {
    data,
    total: Number(countResult[0]?.count ?? 0),
    page,
    pageSize,
    totalPages: Math.ceil(Number(countResult[0]?.count ?? 0) / pageSize),
  };
}
