import {
  pgTable,
  text,
  timestamp,
  integer,
  pgEnum,
  index,
  unique,
} from "drizzle-orm/pg-core";
import { createId } from "../utils";
import { tenants } from "./tenants";
import { products } from "./products";
import { warehouses } from "./warehouses";

export const stockTypeEnum = pgEnum("stock_type", ["good", "bad", "quarantine"]);

export const inventory = pgTable("inventory", {
  id: text("id").primaryKey().$defaultFn(createId),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  productId: text("product_id")
    .notNull()
    .references(() => products.id, { onDelete: "cascade" }),
  warehouseId: text("warehouse_id")
    .notNull()
    .references(() => warehouses.id, { onDelete: "cascade" }),
  quantity: integer("quantity").notNull().default(0),
  reservedQuantity: integer("reserved_quantity").notNull().default(0),
  bufferQuantity: integer("buffer_quantity").notNull().default(0),
  lowStockThreshold: integer("low_stock_threshold").notNull().default(10),
  stockType: stockTypeEnum("stock_type").notNull().default("good"),
  batchNumber: text("batch_number"),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
}, (table) => [
  unique("inventory_product_warehouse_unique").on(table.productId, table.warehouseId, table.stockType),
  index("inventory_tenant_product_idx").on(table.tenantId, table.productId),
  index("inventory_tenant_low_stock_idx").on(table.tenantId, table.lowStockThreshold),
]);

export const inventoryLogs = pgTable("inventory_logs", {
  id: text("id").primaryKey().$defaultFn(createId),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  productId: text("product_id")
    .notNull()
    .references(() => products.id, { onDelete: "cascade" }),
  warehouseId: text("warehouse_id")
    .notNull()
    .references(() => warehouses.id, { onDelete: "cascade" }),
  previousQuantity: integer("previous_quantity").notNull(),
  newQuantity: integer("new_quantity").notNull(),
  change: integer("change").notNull(),
  reason: text("reason").notNull(),
  referenceId: text("reference_id"),
  referenceType: text("reference_type"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});
