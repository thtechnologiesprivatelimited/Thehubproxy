import {
  pgTable,
  text,
  numeric,
  boolean,
  timestamp,
  jsonb,
} from "drizzle-orm/pg-core";
import { createId } from "../utils";
import { tenants } from "./tenants";
import { products } from "./products";

export const variants = pgTable("variants", {
  id: text("id").primaryKey().$defaultFn(createId),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  productId: text("product_id")
    .notNull()
    .references(() => products.id, { onDelete: "cascade" }),
  name: text("name").notNull(), // e.g. "Blue / XL"
  sku: text("sku"),
  price: numeric("price", { precision: 12, scale: 2 }),
  mrp: numeric("mrp", { precision: 12, scale: 2 }),
  costPrice: numeric("cost_price", { precision: 12, scale: 2 }),
  weight: numeric("weight", { precision: 10, scale: 2 }),
  barcode: text("barcode"),
  images: jsonb("images").$type<string[]>().default([]),
  attributes: jsonb("attributes")
    .$type<Record<string, string>>()
    .default({}), // {color: "Blue", size: "XL"}
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});
