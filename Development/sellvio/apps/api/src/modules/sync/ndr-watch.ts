import { eq, inArray } from "drizzle-orm";
import { getDb } from "../../lib/db";
import { recordStatusEvent } from "../orders/status-events";
import { shipments, ndrRecords } from "@repo/db/schema";
import { trackShipment } from "../shipping/service";

/**
 * Detects failed deliveries automatically.
 *
 * A parcel does not become an RTO on the first failed attempt, it becomes one
 * after two or three. That leaves a 24-48 hour window to fix the address or
 * rebook, and sellers miss it because nobody watches the courier panel hourly.
 *
 * This polls in-flight shipments and raises an NDR record the moment the
 * courier reports a failed attempt, so the seller sees it the same day.
 */

/** Courier status text that means "we tried and could not deliver". */
const NDR_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /address.*(incomplete|partial)/i, reason: "address_incomplete" },
  { re: /address.*(incorrect|wrong|not found)|incorrect address/i, reason: "incorrect_address" },
  { re: /customer.*(not available|unavailable|not present)|consignee not available/i, reason: "customer_unavailable" },
  { re: /refus|denied|rejected by customer/i, reason: "refused_delivery" },
  { re: /phone.*(unreachable|switched off|not reachable)|number invalid/i, reason: "phone_unreachable" },
  { re: /out of delivery area|non.?serviceable|out of network/i, reason: "out_of_delivery_area" },
  { re: /undelivered|delivery attempt failed|failed attempt|ndr/i, reason: "other" },
];

function classify(statusText: string): string | null {
  for (const p of NDR_PATTERNS) {
    if (p.re.test(statusText)) return p.reason;
  }
  return null;
}

/** Statuses that mean the parcel is still moving and worth polling. */
const IN_FLIGHT = [
  "created",
  "pickup_scheduled",
  "picked_up",
  "in_transit",
  "out_for_delivery",
] satisfies Array<typeof shipments.$inferSelect["status"]>;

export type NdrWatchResult = {
  shipmentsChecked: number;
  ndrsRaised: number;
  failures: number;
};

export async function runNdrWatch(limit = 200): Promise<NdrWatchResult> {
  const db = getDb();
  const result: NdrWatchResult = { shipmentsChecked: 0, ndrsRaised: 0, failures: 0 };

  const inFlight = await db
    .select({
      id: shipments.id,
      tenantId: shipments.tenantId,
      orderId: shipments.orderId,
      awbNumber: shipments.awbNumber,
      trackingNumber: shipments.trackingNumber,
      status: shipments.status,
    })
    .from(shipments)
    .where(inArray(shipments.status, IN_FLIGHT))
    .limit(limit);

  for (const s of inFlight) {
    const awb = s.awbNumber || s.trackingNumber;
    if (!awb) continue;

    try {
      const info = await trackShipment(s.tenantId, awb);
      result.shipmentsChecked++;

      const latest = [info.status, ...(info.events || []).slice(0, 3).map((e) => `${e.status}`)]
        .filter(Boolean)
        .join(" | ");

      // Record what the courier claims before deciding whether it is an NDR.
      // A "Delivered" or "RTO Initiated" is not a failed delivery and would
      // otherwise be dropped by the classifier below — but those are exactly
      // the claims a dispute turns on later.
      await recordStatusEvent(db, {
        tenantId: s.tenantId,
        orderId: s.orderId,
        status: info.status || latest.slice(0, 200),
        source: "courier",
        sourceRef: awb,
        raw: { status: info.status, events: (info.events || []).slice(0, 5) },
      });

      const reason = classify(latest);
      if (!reason) continue;

      // One live NDR per order: a further failed attempt refreshes the detail
      // rather than filling the seller's list with duplicates.
      const existing = await db.query.ndrRecords.findFirst({
        where: (n, { eq: e, and: a, notInArray: ni }) =>
          a(
            e(n.orderId, s.orderId),
            ni(n.status, ["resolved", "rto_delivered"])
          ),
      });

      if (existing) {
        await db
          .update(ndrRecords)
          .set({ reasonDetail: latest.slice(0, 400) })
          .where(eq(ndrRecords.id, existing.id))
          .catch(() => {});
        continue;
      }

      await db.insert(ndrRecords).values({
        tenantId: s.tenantId,
        orderId: s.orderId,
        reason: reason as never,
        reasonDetail: latest.slice(0, 400),
        status: "failed_delivery" as never,
      } as never);

      const order = await db.query.orders.findFirst({
        where: (o, { eq: e }) => e(o.id, s.orderId),
        columns: {
          customerPhone: true,
          shippingPincode: true,
          shippingAddress: true,
          courierName: true,
        },
      });
      if (order) {
        const { bumpRiskSignals } = await import("../cod/risk-stats");
        await bumpRiskSignals(db, s.tenantId, order, ["ndr"]);
      }

      result.ndrsRaised++;
    } catch {
      // A single unreachable courier account must not stop the sweep
      result.failures++;
    }
  }

  return result;
}
