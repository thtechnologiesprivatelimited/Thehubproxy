import { and, desc, eq } from "drizzle-orm";
import { orderStatusEvents } from "@repo/db/schema";
import type { Database } from "@repo/db";

export type EventSource = "marketplace" | "courier" | "seller" | "system";

export type StatusEventInput = {
  tenantId: string;
  orderId: string;
  /** The source's own wording. */
  status: string;
  source: EventSource;
  sourceRef?: string | null;
  occurredAt?: Date;
  raw?: unknown;
};

/**
 * Map a source's wording onto our own order_status vocabulary.
 * Returns null when nothing fits — better an unmapped event than a wrong one.
 */
// Leading \b everywhere is load-bearing: without it "Undelivered" matches the
// delivered pattern and "Unshipped" matches shipped — turning a failure into a
// success. Negations are also checked before their positive counterparts.
const PATTERNS: Array<[RegExp, string]> = [
  [/\brto\b|return\s*to\s*origin/i, "rto"],
  [/\bun(delivered|shipped)\b|\bnot\s*delivered\b/i, "pending"],
  [/\breturn(ed|ing)?\b|\brefund|\brvp\b/i, "returned"],
  [/\bcancel/i, "cancelled"],
  [/\bdeliver(ed)?\b(?!.*(fail|attempt|unsuccess))/i, "delivered"],
  [/\bout\s*for\s*deliver/i, "out_for_delivery"],
  [/\bin[\s-]*transit\b|\bshipment\s*in\b|\bdispatched\b/i, "in_transit"],
  [/\bship(ped)?\b|\bmanifest|\bpicked\s*up\b/i, "shipped"],
  [/\bready\s*to\s*ship\b|\bpacked\b/i, "ready_to_ship"],
  [/\bprocess|\bprepar/i, "processing"],
  [/\bconfirm|\baccept/i, "confirmed"],
  [/\bpending\b|\bnew\b|\bcreated\b/i, "pending"],
];

export function normalizeStatus(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  for (const [re, value] of PATTERNS) {
    if (re.test(s)) return value;
  }
  return null;
}

/**
 * Append a status event.
 *
 * Deliberately swallows its own errors: this is an observability trail, and it
 * must never take down the fulfilment path that called it.
 *
 * Consecutive identical claims from the same source are skipped. Courier
 * polling runs every fifteen minutes and re-reports the same status each time;
 * without this the table would grow without bound and the timeline would be
 * unreadable. A repeat from a *different* source is always recorded — that
 * disagreement is the signal.
 */
export async function recordStatusEvent(
  db: Database,
  input: StatusEventInput
): Promise<void> {
  try {
    const normalized = normalizeStatus(input.status);

    const [last] = await db
      .select({
        status: orderStatusEvents.status,
        normalized: orderStatusEvents.normalized,
      })
      .from(orderStatusEvents)
      .where(
        and(
          eq(orderStatusEvents.orderId, input.orderId),
          eq(orderStatusEvents.source, input.source)
        )
      )
      .orderBy(desc(orderStatusEvents.occurredAt))
      .limit(1);

    if (last && last.status === input.status && last.normalized === normalized) {
      return;
    }

    await db.insert(orderStatusEvents).values({
      tenantId: input.tenantId,
      orderId: input.orderId,
      status: input.status,
      normalized,
      source: input.source,
      sourceRef: input.sourceRef ?? null,
      occurredAt: input.occurredAt ?? new Date(),
      raw: (input.raw ?? null) as never,
    });

    // Derive the order's status from the whole timeline rather than letting
    // this event overwrite it. Skipped when the claim carries no meaning we
    // recognise — an unmapped courier string should not disturb a settled
    // order.
    if (normalized) {
      const { resolveOrderStatus } = await import("./resolve-status");
      await resolveOrderStatus(db, input.tenantId, input.orderId);
    }
  } catch {
    // Never break the caller.
  }
}

export type StatusConflict = {
  kind:
    | "courier_return_unconfirmed"
    | "delivered_then_returned"
    | "source_disagreement";
  detail: string;
  since: Date | null;
};

/** How long a courier's return claim may stand unconfirmed before it is a conflict. */
const RETURN_CONFIRM_WINDOW_DAYS = 7;

/**
 * Read conflicts out of an order's timeline.
 *
 * This is a query, not a subsystem: everything needed is already in the events.
 */
export async function detectStatusConflicts(
  db: Database,
  tenantId: string,
  orderId: string
): Promise<StatusConflict[]> {
  const events = await db
    .select()
    .from(orderStatusEvents)
    .where(
      and(
        eq(orderStatusEvents.tenantId, tenantId),
        eq(orderStatusEvents.orderId, orderId)
      )
    )
    .orderBy(orderStatusEvents.occurredAt);

  if (events.length === 0) return [];

  const conflicts: StatusConflict[] = [];
  const bySource = (s: string) => events.filter((e) => e.source === s);

  // 1. Courier says the parcel came back; nobody ever confirmed receiving it.
  const courierReturn = bySource("courier").find(
    (e) => e.normalized === "rto" || e.normalized === "returned"
  );
  if (courierReturn) {
    const confirmed = events.some(
      (e) =>
        (e.source === "seller" || e.source === "system") &&
        (e.normalized === "rto" || e.normalized === "returned") &&
        e.occurredAt >= courierReturn.occurredAt
    );
    const ageDays =
      (Date.now() - courierReturn.occurredAt.getTime()) / 86_400_000;
    if (!confirmed && ageDays > RETURN_CONFIRM_WINDOW_DAYS) {
      conflicts.push({
        kind: "courier_return_unconfirmed",
        detail: `Courier reported "${courierReturn.status}" ${Math.floor(
          ageDays
        )} days ago and the return has never been confirmed as received.`,
        since: courierReturn.occurredAt,
      });
    }
  }

  // 2. Delivered, then returned by someone other than the seller.
  const delivered = events.find((e) => e.normalized === "delivered");
  if (delivered) {
    const laterReturn = events.find(
      (e) =>
        (e.normalized === "rto" || e.normalized === "returned") &&
        e.occurredAt > delivered.occurredAt &&
        e.source !== "seller"
    );
    if (laterReturn) {
      conflicts.push({
        kind: "delivered_then_returned",
        detail: `Marked delivered on ${delivered.occurredAt.toDateString()}, then ${
          laterReturn.source
        } reported "${laterReturn.status}".`,
        since: laterReturn.occurredAt,
      });
    }
  }

  // 3. Two sources describing the same order differently, most recent each.
  const latestBySource = new Map<string, (typeof events)[number]>();
  for (const e of events) {
    if (!e.normalized) continue;
    latestBySource.set(e.source, e);
  }
  const terminal = new Set(["delivered", "rto", "returned", "cancelled"]);
  const finals = [...latestBySource.values()].filter(
    (e) => e.normalized && terminal.has(e.normalized)
  );
  const distinct = new Set(finals.map((e) => e.normalized));
  if (distinct.size > 1) {
    conflicts.push({
      kind: "source_disagreement",
      detail: finals
        .map((e) => `${e.source} says ${e.normalized}`)
        .join("; "),
      since: finals.reduce<Date | null>(
        (latest, e) => (!latest || e.occurredAt > latest ? e.occurredAt : latest),
        null
      ),
    });
  }

  return conflicts;
}
