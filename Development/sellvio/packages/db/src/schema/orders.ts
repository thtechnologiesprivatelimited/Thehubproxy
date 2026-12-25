import {
  pgTable,
  text,
  timestamp,
  numeric,
  integer,
  pgEnum,
  jsonb,
  boolean,
  unique,
  index,
} from "drizzle-orm/pg-core";
import { createId } from "../utils";
import { tenants } from "./tenants";
import { products } from "./products";
import { channels } from "./channels";

export const orderStatusEnum = pgEnum("order_status", [
  /**
   * The channel has sent the order but has not confirmed it is real and
   * payable. Clears itself once the channel confirms — the seller is never
   * asked to resolve it, because they have nothing to go on.
   */
  "unverified",
  "pending",
  "confirmed",
  "processing",
  "ready_to_ship",
  "shipped",
  "in_transit",
  "out_for_delivery",
  "delivered",
  "cancelled",
  "returned",
  "rto",
]);

export const paymentStatusEnum = pgEnum("payment_status", [
  "pending",
  "paid",
  "cod",
  "partially_paid",
  "refunded",
  "failed",
]);

export const paymentMethodEnum = pgEnum("payment_method", [
  "prepaid",
  "cod",
  "upi",
  "netbanking",
  "card",
  "wallet",
  "emi",
]);

export const orders = pgTable("orders", {
  id: text("id").primaryKey().$defaultFn(createId),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  channelId: text("channel_id").references(() => channels.id),
  channelOrderId: text("channel_order_id"),
  channel: text("channel").notNull(),
  orderNumber: text("order_number").notNull(),
  status: orderStatusEnum("status").notNull().default("pending"),
  // Customer
  customerName: text("customer_name").notNull(),
  customerPhone: text("customer_phone"),
  customerEmail: text("customer_email"),
  // Shipping address
  shippingAddress: text("shipping_address"),
  shippingCity: text("shipping_city"),
  shippingState: text("shipping_state"),
  shippingPincode: text("shipping_pincode"),
  shippingCountry: text("shipping_country").default("IN"),
  // Amounts
  subtotal: numeric("subtotal", { precision: 12, scale: 2 }).notNull(),
  discount: numeric("discount", { precision: 12, scale: 2 }).default("0"),
  shippingCharge: numeric("shipping_charge", { precision: 12, scale: 2 }).default("0"),
  gstAmount: numeric("gst_amount", { precision: 12, scale: 2 }).default("0"),
  totalAmount: numeric("total_amount", { precision: 12, scale: 2 }).notNull(),
  // Payment
  paymentStatus: paymentStatusEnum("payment_status")
    .notNull()
    .default("pending"),
  paymentMethod: paymentMethodEnum("payment_method"),
  // Shipping
  shipmentId: text("shipment_id"),
  trackingNumber: text("tracking_number"),
  courierName: text("courier_name"),
  labelUrl: text("label_url"),
  /**
   * Who produced the shipping label: "channel" or "sellvio".
   *
   * Marketplaces like Meesho issue the label themselves. Without knowing that,
   * Sellvio books a second shipment for a parcel that already has one, and the
   * seller pays for both.
   */
  labelSource: text("label_source"),
  invoiceNumber: text("invoice_number"),
  // SLA
  slaDeadline: timestamp("sla_deadline", { withTimezone: true }),
  // COD
  isCod: boolean("is_cod").notNull().default(false),
  codAmount: numeric("cod_amount", { precision: 12, scale: 2 }),
  // Metadata
  notes: text("notes"),
  metadata: jsonb("metadata").$type<Record<string, unknown>>().default({}),
  // Timestamps
  orderedAt: timestamp("ordered_at", { withTimezone: true }).notNull(),
  confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
  shippedAt: timestamp("shipped_at", { withTimezone: true }),
  deliveredAt: timestamp("delivered_at", { withTimezone: true }),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
}, (table) => [
  unique("orders_tenant_channel_order_unique").on(table.tenantId, table.channel, table.channelOrderId),
  index("orders_tenant_status_idx").on(table.tenantId, table.status),
  index("orders_tenant_ordered_at_idx").on(table.tenantId, table.orderedAt),
]);

export const orderItems = pgTable("order_items", {
  id: text("id").primaryKey().$defaultFn(createId),
  orderId: text("order_id")
    .notNull()
    .references(() => orders.id, { onDelete: "cascade" }),
  productId: text("product_id").references(() => products.id),
  name: text("name").notNull(),
  sku: text("sku").notNull(),
  quantity: integer("quantity").notNull(),
  unitPrice: numeric("unit_price", { precision: 12, scale: 2 }).notNull(),
  totalPrice: numeric("total_price", { precision: 12, scale: 2 }).notNull(),
  /**
   * What this item cost the seller, captured when the order landed.
   *
   * Snapshotted rather than joined to products.cost_price at read time: a
   * supplier price change would otherwise silently rewrite every historical
   * margin, and the new number would look perfectly plausible.
   */
  unitCost: numeric("unit_cost", { precision: 12, scale: 2 }),
  /** snapshot = captured at order time. estimated = backfilled from today's cost. */
  costSource: text("cost_source"),
  gstRate: numeric("gst_rate", { precision: 5, scale: 2 }),
  hsnCode: text("hsn_code"),
  channelItemId: text("channel_item_id"),
});
