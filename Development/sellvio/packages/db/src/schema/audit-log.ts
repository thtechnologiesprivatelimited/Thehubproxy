import { pgTable, text, timestamp, jsonb } from "drizzle-orm/pg-core";
import { createId } from "../utils";
import { tenants } from "./tenants";

export const auditLogs = pgTable("audit_logs", {
  id: text("id").primaryKey().$defaultFn(createId),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull(),
  userName: text("user_name").notNull(),
  action: text("action").notNull(), // e.g., "order.status_updated", "product.created", "channel.connected"
  entity: text("entity").notNull(), // e.g., "order", "product", "channel"
  entityId: text("entity_id"),
  details: jsonb("details"), // { from: "pending", to: "shipped", orderNumber: "#1234" }
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});
