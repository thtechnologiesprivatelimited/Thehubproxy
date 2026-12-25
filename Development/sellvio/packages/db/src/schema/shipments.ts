import {
  pgTable,
  text,
  timestamp,
  numeric,
  pgEnum,
} from "drizzle-orm/pg-core";
import { createId } from "../utils";
import { tenants } from "./tenants";
import { orders } from "./orders";

export const shipmentStatusEnum = pgEnum("shipment_status", [
  "created",
  "pickup_scheduled",
  "picked_up",
  "in_transit",
  "out_for_delivery",
  "delivered",
  "rto_initiated",
  "rto_delivered",
  "cancelled",
]);

export const shipments = pgTable("shipments", {
  id: text("id").primaryKey().$defaultFn(createId),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  orderId: text("order_id")
    .notNull()
    .references(() => orders.id, { onDelete: "cascade" }),
  aggregator: text("aggregator").notNull(),
  aggregatorOrderId: text("aggregator_order_id"),
  courierName: text("courier_name"),
  trackingNumber: text("tracking_number"),
  awbNumber: text("awb_number"),
  labelUrl: text("label_url"),
  /** "channel" when the marketplace issued this label, "sellvio" when we did. */
  labelSource: text("label_source"),
  manifestUrl: text("manifest_url"),
  status: shipmentStatusEnum("status").notNull().default("created"),
  shippingCost: numeric("shipping_cost", { precision: 12, scale: 2 }),
  weight: numeric("weight", { precision: 10, scale: 2 }),
  estimatedDelivery: timestamp("estimated_delivery", { withTimezone: true }),
  deliveredAt: timestamp("delivered_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});
