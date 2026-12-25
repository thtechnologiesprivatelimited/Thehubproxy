import {
  pgTable,
  text,
  timestamp,
  boolean,
  integer,
  pgEnum,
} from "drizzle-orm/pg-core";
import { createId } from "../utils";
import { tenants } from "./tenants";
import { orders } from "./orders";

export const codRiskLevelEnum = pgEnum("cod_risk_level", [
  "low",
  "medium",
  "high",
]);

export const ndrStatusEnum = pgEnum("ndr_status", [
  "failed_delivery",
  "customer_contacted",
  "reattempt_scheduled",
  "reattempt_success",
  "rto_initiated",
  "rto_delivered",
  "resolved",
]);

export const ndrReasonEnum = pgEnum("ndr_reason", [
  "customer_unavailable",
  "incorrect_address",
  "refused_delivery",
  "phone_unreachable",
  "out_of_delivery_area",
  "address_incomplete",
  "other",
]);

// COD fraud detection records
export const codFraudChecks = pgTable("cod_fraud_checks", {
  id: text("id").primaryKey().$defaultFn(createId),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  orderId: text("order_id")
    .notNull()
    .references(() => orders.id, { onDelete: "cascade" }),
  customerPhone: text("customer_phone"),
  riskLevel: codRiskLevelEnum("risk_level").notNull().default("low"),
  // Flags
  isRepeatPhone: boolean("is_repeat_phone").notNull().default(false),
  previousOrderCount: integer("previous_order_count").notNull().default(0),
  previousCancelCount: integer("previous_cancel_count").notNull().default(0),
  previousRtoCount: integer("previous_rto_count").notNull().default(0),
  isHighValue: boolean("is_high_value").notNull().default(false),
  isNewCustomer: boolean("is_new_customer").notNull().default(true),
  isPincodeFlagged: boolean("is_pincode_flagged").notNull().default(false),
  riskScore: integer("risk_score").notNull().default(0),
  riskReasons: text("risk_reasons"), // comma-separated reasons
  // What the seller did about it.
  //
  // Deliberately a record, not an instruction. A seller cannot decline a
  // marketplace order — they can only cancel, which is heavily penalised and
  // has to be done in the marketplace's own panel. Sellvio flags the risk and
  // notes the decision; it never enacts one.
  //
  // shipping | verified_by_phone | dismissed | cancelled_on_channel
  sellerAction: text("seller_action"),
  sellerNote: text("seller_note"),
  /** @deprecated The old approve/reject flag. Kept so history still reads. */
  isApproved: boolean("is_approved"),
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
  reviewedBy: text("reviewed_by"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// NDR tracking
export const ndrRecords = pgTable("ndr_records", {
  id: text("id").primaryKey().$defaultFn(createId),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  orderId: text("order_id")
    .notNull()
    .references(() => orders.id, { onDelete: "cascade" }),
  status: ndrStatusEnum("status").notNull().default("failed_delivery"),
  reason: ndrReasonEnum("reason").notNull(),
  reasonDetail: text("reason_detail"),
  // Contact attempts
  contactAttempts: integer("contact_attempts").notNull().default(0),
  lastContactAt: timestamp("last_contact_at", { withTimezone: true }),
  customerResponse: text("customer_response"),
  // Reattempt
  reattemptDate: timestamp("reattempt_date", { withTimezone: true }),
  reattemptScheduledAt: timestamp("reattempt_scheduled_at", {
    withTimezone: true,
  }),
  // Resolution
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  resolution: text("resolution"), // "delivered" | "rto" | "cancelled"
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});
