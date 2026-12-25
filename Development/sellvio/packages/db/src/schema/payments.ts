import {
  pgTable,
  text,
  timestamp,
  numeric,
  boolean,
  pgEnum,
  index,
} from "drizzle-orm/pg-core";
import { createId } from "../utils";
import { tenants } from "./tenants";
import { orders } from "./orders";

export const reconciliationStatusEnum = pgEnum("reconciliation_status", [
  "pending",
  "matched",
  "discrepancy",
  "settled",
]);

/**
 * Why a payment came up short. Ordered from most specific explanation to
 * least: an order can satisfy several of these at once, and the classifier
 * reports the one the seller can actually act on.
 */
export const discrepancyTypeEnum = pgEnum("discrepancy_type", [
  "return_not_received",
  "unauthorized_deduction",
  "order_status_conflict",
  "payment_amount_mismatch",
  "unclassified",
]);

export const payments = pgTable("payments", {
  id: text("id").primaryKey().$defaultFn(createId),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  orderId: text("order_id")
    .notNull()
    .references(() => orders.id, { onDelete: "cascade" }),
  channel: text("channel").notNull(),
  expectedAmount: numeric("expected_amount", {
    precision: 12,
    scale: 2,
  }).notNull(),
  receivedAmount: numeric("received_amount", { precision: 12, scale: 2 }),
  discrepancy: numeric("discrepancy", { precision: 12, scale: 2 }),
  commissionCharged: numeric("commission_charged", {
    precision: 12,
    scale: 2,
  }),
  commissionRate: numeric("commission_rate", { precision: 5, scale: 2 }),
  tdsDeducted: numeric("tds_deducted", { precision: 12, scale: 2 }),
  shippingDeducted: numeric("shipping_deducted", { precision: 12, scale: 2 }),
  netPayable: numeric("net_payable", { precision: 12, scale: 2 }),
  transactionId: text("transaction_id"),
  // Marketplace's own settlement identifier. Re-importing the same report
  // updates these rows in place rather than duplicating them.
  settlementRef: text("settlement_ref"),
  discrepancyType: discrepancyTypeEnum("discrepancy_type"),
  /** Human-readable evidence, one reason per line. */
  discrepancyReasons: text("discrepancy_reasons"),
  classifiedAt: timestamp("classified_at", { withTimezone: true }),
  /** auto | seller — a seller override must survive re-classification. */
  classificationSource: text("classification_source"),
  status: reconciliationStatusEnum("status").notNull().default("pending"),
  settledAt: timestamp("settled_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * Itemised settlement breakdown — one row per fee, deduction or credit the
 * marketplace reported against an order.
 *
 * `payments` keeps fixed columns for commission, TDS and shipping, and those
 * stay populated for the existing dashboard. But marketplaces invoice far more
 * fee types than three and add new ones without notice, so the authoritative
 * breakdown lives here, with the marketplace's own wording preserved verbatim.
 *
 * `isExpected` is the interesting column: a fee we recognise is bookkeeping,
 * a fee we do not is the thing the seller wants to see.
 */
export const paymentLineItems = pgTable(
  "payment_line_items",
  {
    id: text("id").primaryKey().$defaultFn(createId),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    paymentId: text("payment_id")
      .notNull()
      .references(() => payments.id, { onDelete: "cascade" }),
    orderId: text("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    // Normalised bucket: principal | commission | shipping | tax | tax_withheld
    //                    | penalty | other
    kind: text("kind").notNull(),
    // The marketplace's own label, kept as-is so a dispute can quote it
    label: text("label").notNull(),
    // Negative = deduction, positive = credit to the seller
    amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
    isExpected: boolean("is_expected").notNull().default(true),
    source: text("source").notNull().default("settlement_csv"),
    settlementRef: text("settlement_ref"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("payment_line_items_tenant_payment_idx").on(
      table.tenantId,
      table.paymentId
    ),
    index("payment_line_items_order_idx").on(table.orderId),
  ]
);
