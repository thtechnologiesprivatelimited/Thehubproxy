import {
  pgTable,
  text,
  timestamp,
  boolean,
  numeric,
  jsonb,
  unique,
} from "drizzle-orm/pg-core";
import { createId } from "../utils";
import { tenants } from "./tenants";

export const products = pgTable("products", {
  id: text("id").primaryKey().$defaultFn(createId),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  sku: text("sku").notNull(),
  description: text("description"),
  shortDescription: text("short_description"),
  price: numeric("price", { precision: 12, scale: 2 }).notNull(),
  mrp: numeric("mrp", { precision: 12, scale: 2 }),
  costPrice: numeric("cost_price", { precision: 12, scale: 2 }),
  gstRate: numeric("gst_rate", { precision: 5, scale: 2 })
    .notNull()
    .default("18"),
  hsnCode: text("hsn_code"),
  weight: numeric("weight", { precision: 10, scale: 2 }),
  length: numeric("length", { precision: 10, scale: 2 }),
  width: numeric("width", { precision: 10, scale: 2 }),
  height: numeric("height", { precision: 10, scale: 2 }),
  images: jsonb("images").$type<string[]>().default([]),
  category: text("category"),
  subcategory: text("subcategory"),
  brand: text("brand"),
  barcode: text("barcode"),
  isActive: boolean("is_active").notNull().default(true),
  // Channel-specific IDs for mapping
  shopifyProductId: text("shopify_product_id"),
  amazonAsin: text("amazon_asin"),
  flipkartListingId: text("flipkart_listing_id"),
  meeshoProductId: text("meesho_product_id"),
  ondcItemId: text("ondc_item_id"),
  // Metadata
  tags: jsonb("tags").$type<string[]>().default([]),
  attributes: jsonb("attributes").$type<Record<string, string>>().default({}),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
}, (table) => [
  unique("products_tenant_sku_unique").on(table.tenantId, table.sku),
]);

export const skuMappings = pgTable("sku_mappings", {
  id: text("id").primaryKey().$defaultFn(createId),
  tenantId: text("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  productId: text("product_id")
    .notNull()
    .references(() => products.id, { onDelete: "cascade" }),
  channel: text("channel").notNull(),
  channelSku: text("channel_sku").notNull(),
  channelProductId: text("channel_product_id"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});
