import { and, eq, sql } from "drizzle-orm";
import { inventory, inventoryLogs, products } from "@repo/db/schema";
import type { Database } from "@repo/db";
import crypto from "crypto";

/**
 * Receiving stock by scanning.
 *
 * A whole scanning run commits as one event: every line shares a session
 * reference, so the run is auditable and reversible together rather than as
 * forty loose adjustments nobody can tie back to a delivery.
 *
 * Scanning two hundred items must not be two hundred round trips either — the
 * device accumulates the count and sends it once.
 */

export type ScanLine = { productId: string; quantity: number };

export type ReceiveResult = {
  sessionId: string;
  warehouseId: string;
  applied: Array<{
    productId: string;
    sku: string;
    name: string;
    previous: number;
    added: number;
    now: number;
  }>;
  skipped: Array<{ productId: string; reason: string }>;
  totalUnits: number;
};

export async function receiveStock(
  db: Database,
  tenantId: string,
  warehouseId: string,
  lines: ScanLine[]
): Promise<ReceiveResult> {
  const sessionId = crypto.randomBytes(12).toString("hex");
  const result: ReceiveResult = {
    sessionId,
    warehouseId,
    applied: [],
    skipped: [],
    totalUnits: 0,
  };

  for (const line of lines) {
    if (line.quantity <= 0) {
      result.skipped.push({ productId: line.productId, reason: "Zero quantity" });
      continue;
    }

    const product = await db.query.products.findFirst({
      where: (p, { eq: e, and: a }) =>
        a(e(p.id, line.productId), e(p.tenantId, tenantId)),
      columns: { id: true, sku: true, name: true },
    });
    if (!product) {
      result.skipped.push({ productId: line.productId, reason: "Not your product" });
      continue;
    }

    const existing = await db.query.inventory.findFirst({
      where: (i, { eq: e, and: a }) =>
        a(
          e(i.tenantId, tenantId),
          e(i.productId, line.productId),
          e(i.warehouseId, warehouseId)
        ),
    });

    const previous = existing?.quantity ?? 0;
    const now = previous + line.quantity;

    if (existing) {
      await db
        .update(inventory)
        .set({ quantity: now, updatedAt: new Date() })
        .where(eq(inventory.id, existing.id));
    } else {
      // First time this product has been stocked at this warehouse.
      await db.insert(inventory).values({
        tenantId,
        productId: line.productId,
        warehouseId,
        quantity: now,
      });
    }

    await db.insert(inventoryLogs).values({
      tenantId,
      productId: line.productId,
      warehouseId,
      previousQuantity: previous,
      newQuantity: now,
      change: line.quantity,
      reason: "Received by scan",
      referenceId: sessionId,
      referenceType: "scan_receive",
    });

    result.applied.push({
      productId: line.productId,
      sku: product.sku,
      name: product.name,
      previous,
      added: line.quantity,
      now,
    });
    result.totalUnits += line.quantity;
  }

  return result;
}

/**
 * Undo a receiving session.
 *
 * Mis-scans are normal and a seller who cannot reverse a run will stop
 * trusting the count. Reversal writes its own log lines rather than deleting
 * the originals — the history of what happened stays intact.
 */
export async function undoReceive(
  db: Database,
  tenantId: string,
  sessionId: string
): Promise<{ reversed: number }> {
  const entries = await db
    .select()
    .from(inventoryLogs)
    .where(
      and(
        eq(inventoryLogs.tenantId, tenantId),
        eq(inventoryLogs.referenceId, sessionId),
        eq(inventoryLogs.referenceType, "scan_receive")
      )
    );

  let reversed = 0;
  for (const entry of entries) {
    const inv = await db.query.inventory.findFirst({
      where: (i, { eq: e, and: a }) =>
        a(
          e(i.tenantId, tenantId),
          e(i.productId, entry.productId),
          e(i.warehouseId, entry.warehouseId)
        ),
    });
    if (!inv) continue;

    const previous = inv.quantity;
    const now = Math.max(0, previous - entry.change);

    await db
      .update(inventory)
      .set({ quantity: now, updatedAt: new Date() })
      .where(eq(inventory.id, inv.id));

    await db.insert(inventoryLogs).values({
      tenantId,
      productId: entry.productId,
      warehouseId: entry.warehouseId,
      previousQuantity: previous,
      newQuantity: now,
      change: -entry.change,
      reason: "Reversed a scan session",
      referenceId: sessionId,
      referenceType: "scan_receive_undo",
    });
    reversed++;
  }

  return { reversed };
}

/**
 * Look up a scanned code.
 *
 * Tries barcode first, then SKU — sellers scan both, and a code that is
 * printed on the box is as often the SKU as a barcode.
 */
export async function lookupScan(
  db: Database,
  tenantId: string,
  code: string,
  warehouseId?: string
) {
  const trimmed = code.trim();
  const product = await db.query.products.findFirst({
    where: (p, { eq: e, and: a, or: o }) =>
      a(e(p.tenantId, tenantId), o(e(p.barcode, trimmed), e(p.sku, trimmed))),
    columns: { id: true, sku: true, name: true, barcode: true, price: true },
  });
  if (!product) return { found: false as const, code: trimmed };

  let onHand: number | null = null;
  if (warehouseId) {
    const [row] = await db
      .select({ q: sql<number>`coalesce(${inventory.quantity}, 0)` })
      .from(inventory)
      .where(
        and(
          eq(inventory.tenantId, tenantId),
          eq(inventory.productId, product.id),
          eq(inventory.warehouseId, warehouseId)
        )
      )
      .limit(1);
    onHand = Number(row?.q ?? 0);
  }

  return { found: true as const, product, onHand };
}

/** Attach a scanned barcode to a product that does not have one yet. */
export async function linkBarcode(
  db: Database,
  tenantId: string,
  productId: string,
  barcode: string
): Promise<{ ok: boolean; message?: string }> {
  const clash = await db.query.products.findFirst({
    where: (p, { eq: e, and: a }) =>
      a(e(p.tenantId, tenantId), e(p.barcode, barcode.trim())),
    columns: { id: true, name: true },
  });
  if (clash && clash.id !== productId) {
    return { ok: false, message: `That barcode is already on ${clash.name}` };
  }

  await db
    .update(products)
    .set({ barcode: barcode.trim() })
    .where(and(eq(products.tenantId, tenantId), eq(products.id, productId)));
  return { ok: true };
}


/**
 * Stocktake: compare a physical count against what the system believes.
 *
 * Two rules, both there to stop a routine count becoming a trading outage:
 *
 *  - Only products that were actually scanned are considered. A partial count
 *    must never zero the shelf, because zero stock propagates to marketplaces
 *    and delists listings — a Tuesday afternoon count would take a seller's
 *    products down.
 *  - The variance is shown before anything is written. The difference between
 *    expected and counted is the entire point of counting: it is where
 *    shrinkage, mis-picking and receiving errors become visible. Silently
 *    correcting the number throws away the only insight the exercise produces.
 */

export type CountLine = { productId: string; counted: number };

export type VarianceLine = {
  productId: string;
  sku: string;
  name: string;
  expected: number;
  counted: number;
  difference: number;
};

export async function stocktakeVariance(
  db: Database,
  tenantId: string,
  warehouseId: string,
  lines: CountLine[]
): Promise<{ lines: VarianceLine[]; totalDifference: number }> {
  const out: VarianceLine[] = [];

  for (const line of lines) {
    const product = await db.query.products.findFirst({
      where: (p, { eq: e, and: a }) =>
        a(e(p.id, line.productId), e(p.tenantId, tenantId)),
      columns: { id: true, sku: true, name: true },
    });
    if (!product) continue;

    const inv = await db.query.inventory.findFirst({
      where: (i, { eq: e, and: a }) =>
        a(
          e(i.tenantId, tenantId),
          e(i.productId, line.productId),
          e(i.warehouseId, warehouseId)
        ),
      columns: { quantity: true },
    });

    const expected = inv?.quantity ?? 0;
    out.push({
      productId: product.id,
      sku: product.sku,
      name: product.name,
      expected,
      counted: line.counted,
      difference: line.counted - expected,
    });
  }

  out.sort((a, b) => Math.abs(b.difference) - Math.abs(a.difference));
  return {
    lines: out,
    totalDifference: out.reduce((t, l) => t + l.difference, 0),
  };
}

/**
 * Apply the lines a seller accepted after reviewing the variance.
 *
 * Sets the counted figure as the truth, rather than adding to it — this is a
 * correction, not a receipt. Each line is logged against one session so the
 * whole count can be traced or reversed together.
 */
export async function applyStocktake(
  db: Database,
  tenantId: string,
  warehouseId: string,
  lines: CountLine[]
): Promise<{ sessionId: string; adjusted: number; net: number }> {
  const sessionId = crypto.randomBytes(12).toString("hex");
  let adjusted = 0;
  let net = 0;

  for (const line of lines) {
    const inv = await db.query.inventory.findFirst({
      where: (i, { eq: e, and: a }) =>
        a(
          e(i.tenantId, tenantId),
          e(i.productId, line.productId),
          e(i.warehouseId, warehouseId)
        ),
    });

    const previous = inv?.quantity ?? 0;
    const now = Math.max(0, Math.round(line.counted));
    if (previous === now) continue;

    if (inv) {
      await db
        .update(inventory)
        .set({ quantity: now, updatedAt: new Date() })
        .where(eq(inventory.id, inv.id));
    } else {
      await db.insert(inventory).values({
        tenantId,
        productId: line.productId,
        warehouseId,
        quantity: now,
      });
    }

    await db.insert(inventoryLogs).values({
      tenantId,
      productId: line.productId,
      warehouseId,
      previousQuantity: previous,
      newQuantity: now,
      change: now - previous,
      reason: "Stocktake correction",
      referenceId: sessionId,
      referenceType: "stocktake",
    });

    adjusted++;
    net += now - previous;
  }

  return { sessionId, adjusted, net };
}
