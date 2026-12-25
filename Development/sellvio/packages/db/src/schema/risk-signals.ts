import {
  pgTable,
  text,
  integer,
  timestamp,
  primaryKey,
  index,
} from "drizzle-orm/pg-core";
import { tenants } from "./tenants";

/**
 * Per-seller behavioural counters, maintained incrementally.
 *
 * Risk scoring used to scan the seller's whole order history on every incoming
 * order. That is invisible at fifty orders a day and a repeated table scan on
 * the sync hot path at a thousand. These counters are bumped on state
 * transitions instead, so intake is four exact primary-key lookups no matter
 * how much history exists.
 *
 * It also makes flags *seller-derived*. A pincode is only risky relative to
 * this seller's own baseline — a Tier-3 seller's normal RTO rate is a metro
 * seller's alarm, and a hardcoded list of "bad pincodes" is wrong for both.
 */
export const riskSignalStats = pgTable(
  "risk_signal_stats",
  {
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    /** phone | pincode | courier | address_hash */
    dimension: text("dimension").notNull(),
    /** The phone number, pincode, courier name or address hash itself. */
    value: text("value").notNull(),

    orders: integer("orders").notNull().default(0),
    delivered: integer("delivered").notNull().default(0),
    rto: integer("rto").notNull().default(0),
    cancelled: integer("cancelled").notNull().default(0),
    ndr: integer("ndr").notNull().default(0),
    discrepancies: integer("discrepancies").notNull().default(0),

    lastEventAt: timestamp("last_event_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.dimension, table.value] }),
    index("risk_signal_stats_tenant_dim_idx").on(table.tenantId, table.dimension),
  ]
);
