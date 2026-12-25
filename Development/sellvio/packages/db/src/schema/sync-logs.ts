import { pgTable, text, timestamp, jsonb, pgEnum, index } from "drizzle-orm/pg-core";
import { createId } from "../utils";
import { tenants } from "./tenants";

export const syncStatusEnum = pgEnum("sync_status", [
  "success", "failed", "pending_review", "rejected"
]);

export const syncActionEnum = pgEnum("sync_action", [
  "product_push", "product_update", "product_delete",
  "inventory_push", "order_status_push", "price_push"
]);

export const syncLogs = pgTable("sync_logs", {
  id: text("id").primaryKey().$defaultFn(createId),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  productId: text("product_id"),
  orderId: text("order_id"),
  channel: text("channel").notNull(),
  action: syncActionEnum("action").notNull(),
  status: syncStatusEnum("status").notNull(),
  channelProductId: text("channel_product_id"),
  errorMessage: text("error_message"),
  requestPayload: jsonb("request_payload"),
  responsePayload: jsonb("response_payload"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("sync_logs_tenant_channel_idx").on(table.tenantId, table.channel),
  index("sync_logs_tenant_status_idx").on(table.tenantId, table.status),
]);

export const channelListingStatusEnum = pgEnum("channel_listing_status", [
  "not_listed", "pending_review", "live", "rejected", "error", "delisted"
]);

export const productChannelStatus = pgTable("product_channel_status", {
  id: text("id").primaryKey().$defaultFn(createId),
  tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  productId: text("product_id").notNull(),
  channel: text("channel").notNull(),
  status: channelListingStatusEnum("status").notNull().default("not_listed"),
  channelProductId: text("channel_product_id"),
  channelUrl: text("channel_url"),
  lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
  lastError: text("last_error"),
  rejectionReason: text("rejection_reason"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});
