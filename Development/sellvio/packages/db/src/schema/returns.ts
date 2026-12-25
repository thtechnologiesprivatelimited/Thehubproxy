import {
  pgTable,
  text,
  timestamp,
  numeric,
  pgEnum,
  jsonb,
} from "drizzle-orm/pg-core";
import { createId } from "../utils";
import { tenants } from "./tenants";
import { orders } from "./orders";

export const returnStatusEnum = pgEnum("return_status", [
  "requested",
  "approved",
  "rejected",
  "pickup_scheduled",
  "picked_up",
  "received",
  "inspected",
  "refund_initiated",
  "refund_completed",
  "closed",
]);

export const returnReasonEnum = pgEnum("return_reason", [
  "damaged",
  "wrong_item",
  "not_as_described",
  "size_issue",
  "quality_issue",
  "changed_mind",
  "other",
]);

export const returns = pgTable("returns", {
  id: text("id").primaryKey().$defaultFn(createId),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  orderId: text("order_id")
    .notNull()
    .references(() => orders.id, { onDelete: "cascade" }),
  channel: text("channel").notNull(),
  channelReturnId: text("channel_return_id"),
  reason: returnReasonEnum("reason").notNull(),
  reasonDetail: text("reason_detail"),
  status: returnStatusEnum("status").notNull().default("requested"),
  customerPhotos: jsonb("customer_photos").$type<string[]>().default([]),
  sellerResponse: text("seller_response"),
  refundAmount: numeric("refund_amount", { precision: 12, scale: 2 }),
  restockable: text("restockable"),
  // Set once the goods are actually put back. Null means it has not happened,
  // whatever `restockable` claims.
  restockedAt: timestamp("restocked_at", { withTimezone: true }),
  restockCondition: text("restock_condition"),
  trackingNumber: text("tracking_number"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});
