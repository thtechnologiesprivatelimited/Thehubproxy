import {
  pgTable,
  text,
  timestamp,
  jsonb,
  index,
} from "drizzle-orm/pg-core";
import { createId } from "../utils";
import { tenants } from "./tenants";
import { orders } from "./orders";

/**
 * Append-only timeline of everything that claimed an order changed state.
 *
 * `orders.status` is a single mutable column: it tells you where an order is
 * now, and nothing about how it got there or who said so. That is enough to
 * run fulfilment and useless for a dispute.
 *
 * The case this exists for: a courier reports "returned" and no one ever
 * received the parcel back. With one status column that is silence — the order
 * simply reads `returned`. With a timeline it is a conflict, because the
 * courier's claim has no matching seller receipt.
 *
 * Never updated, never deleted. Rows are evidence.
 */
export const orderStatusEvents = pgTable(
  "order_status_events",
  {
    id: text("id").primaryKey().$defaultFn(createId),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    orderId: text("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    /** Exactly as the source worded it — "RTO Initiated", "Delivered to neighbour". */
    status: text("status").notNull(),
    /** Mapped into our order_status vocabulary, null when nothing fits. */
    normalized: text("normalized"),
    /** marketplace | courier | seller | system */
    source: text("source").notNull(),
    /** AWB, settlement id, acting user id — whatever identifies the claimant. */
    sourceRef: text("source_ref"),
    /** When the source says it happened. */
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    /** When we found out, which is often materially later. */
    recordedAt: timestamp("recorded_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** Original payload, kept for disputes. */
    raw: jsonb("raw"),
  },
  (table) => [
    index("order_status_events_order_idx").on(
      table.tenantId,
      table.orderId,
      table.occurredAt
    ),
    index("order_status_events_tenant_source_idx").on(
      table.tenantId,
      table.source,
      table.occurredAt
    ),
  ]
);
