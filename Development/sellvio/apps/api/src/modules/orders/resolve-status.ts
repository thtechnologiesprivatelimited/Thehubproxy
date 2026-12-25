import { and, eq } from "drizzle-orm";
import { orders, orderStatusEvents } from "@repo/db/schema";
import type { Database } from "@repo/db";

/**
 * Decide an order's status from everything that claimed it changed.
 *
 * Until now `orders.status` was last-write-wins: whichever source wrote most
 * recently won, so a courier reporting Delivered and a channel reporting
 * Cancelled left whichever happened to land second. With three sources writing
 * — marketplace, courier and seller — that is not a race worth losing.
 *
 * Each source owns the states it can actually know about:
 *
 *   courier      what physically happened to the parcel
 *   marketplace  whether the order still exists to be fulfilled
 *   seller       their own fulfilment progress, and nothing beyond it
 *
 * A seller cannot mark an order delivered, because they are not the one who
 * delivered it. A courier cannot cancel an order, because cancellation is the
 * marketplace's decision.
 */

/** Who may assert what. Anything not listed is ignored from that source. */
const AUTHORITY: Record<string, Set<string>> = {
  courier: new Set([
    "shipped",
    "in_transit",
    "out_for_delivery",
    "delivered",
    "rto",
    "returned",
  ]),
  marketplace: new Set([
    "pending",
    "confirmed",
    "cancelled",
    "returned",
    "delivered",
  ]),
  seller: new Set([
    "confirmed",
    "processing",
    "ready_to_ship",
    "cancelled",
    "returned",
    "rto",
  ]),
  system: new Set(["ready_to_ship", "shipped"]),
};

/** How far along the fulfilment path a state is. Terminal states sit outside it. */
const RANK: Record<string, number> = {
  pending: 0,
  confirmed: 1,
  processing: 2,
  ready_to_ship: 3,
  shipped: 4,
  in_transit: 5,
  out_for_delivery: 6,
  delivered: 7,
};

/** Ends the order. Ordered by how strongly they settle it. */
const TERMINAL = ["delivered", "rto", "returned", "cancelled"];

export type Resolution = {
  status: string | null;
  changedFrom?: string;
  reason: string;
};

export async function resolveOrderStatus(
  db: Database,
  tenantId: string,
  orderId: string
): Promise<Resolution> {
  const events = await db
    .select({
      normalized: orderStatusEvents.normalized,
      source: orderStatusEvents.source,
      occurredAt: orderStatusEvents.occurredAt,
    })
    .from(orderStatusEvents)
    .where(
      and(
        eq(orderStatusEvents.tenantId, tenantId),
        eq(orderStatusEvents.orderId, orderId)
      )
    )
    .orderBy(orderStatusEvents.occurredAt);

  // Only claims a source is entitled to make.
  const valid = events.filter(
    (e) => e.normalized && AUTHORITY[e.source]?.has(e.normalized)
  );
  if (valid.length === 0) return { status: null, reason: "No authoritative events" };

  const order = await db.query.orders.findFirst({
    where: (o, { eq: e, and: a }) => a(e(o.id, orderId), e(o.tenantId, tenantId)),
    columns: { status: true },
  });
  if (!order) return { status: null, reason: "Order not found" };

  let decided: string | null = null;
  let reason = "";

  // A courier's word on delivery, RTO or return is the physical fact and
  // outranks everything, including a cancellation — a parcel that was
  // cancelled on paper and delivered anyway was delivered.
  const courierTerminal = [...valid]
    .reverse()
    .find((e) => e.source === "courier" && TERMINAL.includes(e.normalized!));

  const cancelled = valid.find(
    (e) => e.normalized === "cancelled" && (e.source === "marketplace" || e.source === "seller")
  );

  if (courierTerminal && cancelled) {
    // Whichever happened later describes the parcel's real fate.
    if (courierTerminal.occurredAt >= cancelled.occurredAt) {
      decided = courierTerminal.normalized!;
      reason = `Courier reported ${decided} after the order was cancelled`;
    } else {
      decided = "cancelled";
      reason = "Cancelled after the courier's last update";
    }
  } else if (courierTerminal) {
    decided = courierTerminal.normalized!;
    reason = `Courier reported ${decided}`;
  } else if (cancelled) {
    decided = "cancelled";
    reason = `Cancelled by ${cancelled.source}`;
  } else {
    // Nothing terminal: the order is as far along as the furthest credible
    // claim. Progress never runs backwards on a late-arriving stale update.
    let best = -1;
    for (const e of valid) {
      const rank = RANK[e.normalized!];
      if (rank !== undefined && rank > best) {
        best = rank;
        decided = e.normalized!;
        reason = `Furthest progress reported, by ${e.source}`;
      }
    }
  }

  // An order held as unverified was held deliberately — by accept-mode policy,
  // not by anything a source claimed. The marketplace's own "pending" event
  // arrives moments later and must not release the hold; only real forward
  // progress does.
  if (
    order.status === "unverified" &&
    decided !== null &&
    (RANK[decided] ?? 99) <= RANK.pending!
  ) {
    return { status: "unverified", reason: "Held pending channel confirmation" };
  }

  if (!decided || decided === order.status) {
    return { status: decided, reason: decided ? "Already correct" : reason };
  }

  await db
    .update(orders)
    .set({
      status: decided as never,
      ...(decided === "delivered" ? { deliveredAt: new Date() } : {}),
      ...(decided === "cancelled" ? { cancelledAt: new Date() } : {}),
    })
    .where(and(eq(orders.id, orderId), eq(orders.tenantId, tenantId)));

  return { status: decided, changedFrom: order.status, reason };
}
