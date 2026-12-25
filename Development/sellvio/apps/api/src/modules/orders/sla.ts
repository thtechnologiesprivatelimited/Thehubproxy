import { sql } from "drizzle-orm";
import { orders } from "@repo/db/schema";

/**
 * Dispatch deadlines.
 *
 * The SLA a marketplace measures is about *dispatch*, not delivery. Once a
 * parcel is handed to a courier the seller has met it, whatever happens next.
 *
 * The old check excluded only delivered, cancelled and returned orders, so
 * everything shipped and still in transit counted as a breach — most of a
 * healthy seller's in-flight orders flagged as broken promises, which teaches
 * them to ignore the number.
 */

/** Reached the courier. Anything from here on has met its dispatch SLA. */
export const DISPATCHED = [
  "ready_to_ship",
  "shipped",
  "in_transit",
  "out_for_delivery",
  "delivered",
];

/** Nothing left to dispatch. */
export const CLOSED = ["cancelled", "returned", "rto"];

/**
 * Conservative starting points, not marketplace rules.
 *
 * A seller's real window depends on fulfilment type, category and tier, so
 * these are deliberately tight — being warned early costs a glance, being
 * told you are fine when you are late costs a metric you cannot repair.
 */
const DEFAULT_HOURS: Record<string, number> = {
  amazon: 24,
  flipkart: 24,
  meesho: 48,
  myntra: 48,
  ajio: 48,
  nykaa: 48,
  shopify: 72,
  woocommerce: 72,
  ondc: 24,
  offline: 0,
};

export function defaultSlaHours(channel: string): number {
  return DEFAULT_HOURS[channel] ?? 48;
}

/** Deadline for one order, using the seller's own window where they set one. */
export function dispatchDeadline(
  orderedAt: Date,
  channel: string,
  channelSlaHours?: number | null
): Date {
  const hours =
    channelSlaHours && channelSlaHours > 0
      ? channelSlaHours
      : defaultSlaHours(channel);
  return new Date(orderedAt.getTime() + hours * 3600_000);
}

/** Orders past their deadline that have still not been dispatched. */
export function breachedCondition(now: Date) {
  return sql`
    ${orders.slaDeadline} IS NOT NULL
    AND ${orders.slaDeadline} < ${now}
    AND ${orders.status} NOT IN (${sql.join(
      [...DISPATCHED, ...CLOSED].map((s) => sql`${s}`),
      sql`, `
    )})
  `;
}

/** How long is left, for display. Negative once the deadline has passed. */
export function hoursLeft(deadline: Date | null): number | null {
  if (!deadline) return null;
  return Math.round(((deadline.getTime() - Date.now()) / 3600_000) * 10) / 10;
}
