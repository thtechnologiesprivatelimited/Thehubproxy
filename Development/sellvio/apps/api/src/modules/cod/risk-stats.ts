import crypto from "crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { riskSignalStats } from "@repo/db/schema";
import type { Database } from "@repo/db";

export type Dimension = "phone" | "pincode" | "courier" | "address_hash";

/** Counters that can be incremented by an event. */
export type Counter =
  | "orders"
  | "delivered"
  | "rto"
  | "cancelled"
  | "ndr"
  | "discrepancies";

export type SignalRow = {
  orders: number;
  delivered: number;
  rto: number;
  cancelled: number;
  ndr: number;
  discrepancies: number;
};

const EMPTY: SignalRow = {
  orders: 0,
  delivered: 0,
  rto: 0,
  cancelled: 0,
  ndr: 0,
  discrepancies: 0,
};

/** Last 10 digits — the same number arrives with and without +91. */
export function normalizePhone(raw: string | null | undefined): string | null {
  const digits = (raw || "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : null;
}

/**
 * Stable key for "the same doorstep".
 *
 * Hashed rather than stored raw so these counters survive the PII retention
 * purge: the address itself is redacted 30 days after delivery, but the
 * behavioural history attached to it stays usable.
 */
export function addressHash(
  address: string | null | undefined,
  pincode: string | null | undefined
): string | null {
  const a = (address || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const p = (pincode || "").replace(/\D/g, "");
  if (a.length < 8 || !p) return null;
  return crypto.createHash("sha256").update(`${a}|${p}`).digest("hex").slice(0, 32);
}

export type OrderKeys = {
  phone: string | null;
  pincode: string | null;
  courier: string | null;
  addressHash: string | null;
};

export function keysForOrder(order: {
  customerPhone?: string | null;
  shippingPincode?: string | null;
  shippingAddress?: string | null;
  courierName?: string | null;
}): OrderKeys {
  return {
    phone: normalizePhone(order.customerPhone),
    pincode: (order.shippingPincode || "").replace(/\D/g, "") || null,
    courier: order.courierName?.trim().toLowerCase() || null,
    addressHash: addressHash(order.shippingAddress, order.shippingPincode),
  };
}

const DIMENSION_OF: Array<[Dimension, keyof OrderKeys]> = [
  ["phone", "phone"],
  ["pincode", "pincode"],
  ["courier", "courier"],
  ["address_hash", "addressHash"],
];

/**
 * Increment a counter across every dimension this order belongs to.
 *
 * Upsert, so the first event for a value creates its row. Errors are
 * swallowed: these are advisory counters and must never break fulfilment.
 */
export async function bumpRiskSignals(
  db: Database,
  tenantId: string,
  order: Parameters<typeof keysForOrder>[0],
  counters: Counter[]
): Promise<void> {
  if (counters.length === 0) return;
  try {
    const keys = keysForOrder(order);
    for (const [dimension, field] of DIMENSION_OF) {
      const value = keys[field];
      if (!value) continue;

      const increments = Object.fromEntries(
        counters.map((c) => [c, sql`${riskSignalStats[c]} + 1`])
      );
      const initial = Object.fromEntries(counters.map((c) => [c, 1]));

      await db
        .insert(riskSignalStats)
        .values({ tenantId, dimension, value, ...initial } as never)
        .onConflictDoUpdate({
          target: [
            riskSignalStats.tenantId,
            riskSignalStats.dimension,
            riskSignalStats.value,
          ],
          set: { ...increments, lastEventAt: new Date() } as never,
        });
    }
  } catch {
    // Advisory only.
  }
}

/** Four exact primary-key lookups. Constant time regardless of history size. */
export async function lookupRiskSignals(
  db: Database,
  tenantId: string,
  keys: OrderKeys
): Promise<Record<Dimension, SignalRow>> {
  const out: Record<Dimension, SignalRow> = {
    phone: { ...EMPTY },
    pincode: { ...EMPTY },
    courier: { ...EMPTY },
    address_hash: { ...EMPTY },
  };

  const wanted = DIMENSION_OF.map(([d, f]) => [d, keys[f]] as const).filter(
    (pair): pair is readonly [Dimension, string] => Boolean(pair[1])
  );
  if (wanted.length === 0) return out;

  const rows = await db
    .select()
    .from(riskSignalStats)
    .where(
      and(
        eq(riskSignalStats.tenantId, tenantId),
        inArray(
          riskSignalStats.value,
          wanted.map(([, v]) => v)
        )
      )
    );

  for (const row of rows) {
    const match = wanted.find(
      ([d, v]) => d === row.dimension && v === row.value
    );
    if (!match) continue;
    out[match[0]] = {
      orders: row.orders,
      delivered: row.delivered,
      rto: row.rto,
      cancelled: row.cancelled,
      ndr: row.ndr,
      discrepancies: row.discrepancies,
    };
  }

  return out;
}

/**
 * This seller's own RTO rate across all pincodes.
 *
 * The comparison point for "is this pincode bad" — bad only ever means bad
 * *for you*.
 */
export async function tenantRtoBaseline(
  db: Database,
  tenantId: string
): Promise<{ rate: number; orders: number }> {
  const [row] = await db
    .select({
      orders: sql<number>`coalesce(sum(${riskSignalStats.orders}), 0)`,
      rto: sql<number>`coalesce(sum(${riskSignalStats.rto}), 0)`,
    })
    .from(riskSignalStats)
    .where(
      and(
        eq(riskSignalStats.tenantId, tenantId),
        eq(riskSignalStats.dimension, "pincode")
      )
    );

  const orders = Number(row?.orders ?? 0);
  const rto = Number(row?.rto ?? 0);
  return { rate: orders > 0 ? rto / orders : 0, orders };
}

/** A pincode needs this much of its own history before it can be judged. */
export const PINCODE_MIN_ORDERS = 10;
/** ...and must be this many times worse than the seller's own baseline. */
export const PINCODE_RATIO = 2;

export function isPincodeRisky(
  stats: SignalRow,
  baseline: { rate: number; orders: number }
): boolean {
  if (stats.orders < PINCODE_MIN_ORDERS) return false;
  if (baseline.rate <= 0) return false;
  return stats.rto / stats.orders > baseline.rate * PINCODE_RATIO;
}

/**
 * Rebuild every counter from existing orders.
 *
 * The counters are maintained forward from now, so a seller with history would
 * otherwise start blind. Deletes and recomputes, making it safe to re-run.
 */
export async function backfillRiskSignals(
  db: Database,
  tenantId: string
): Promise<{ orders: number; rows: number }> {
  await db.delete(riskSignalStats).where(eq(riskSignalStats.tenantId, tenantId));

  const rows = await db.query.orders.findMany({
    where: (o, { eq: e }) => e(o.tenantId, tenantId),
    columns: {
      customerPhone: true,
      shippingPincode: true,
      shippingAddress: true,
      courierName: true,
      status: true,
    },
  });

  for (const o of rows) {
    const counters: Counter[] = ["orders"];
    if (o.status === "delivered") counters.push("delivered");
    if (o.status === "rto") counters.push("rto");
    if (o.status === "cancelled") counters.push("cancelled");
    await bumpRiskSignals(db, tenantId, o, counters);
  }

  const [count] = await db
    .select({ n: sql<number>`count(*)` })
    .from(riskSignalStats)
    .where(eq(riskSignalStats.tenantId, tenantId));

  return { orders: rows.length, rows: Number(count?.n ?? 0) };
}
