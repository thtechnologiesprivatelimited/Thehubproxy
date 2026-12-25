import {
  pgTable,
  text,
  integer,
  timestamp,
  index,
  unique,
} from "drizzle-orm/pg-core";
import { createId } from "../utils";
import { tenants } from "./tenants";
import { products } from "./products";

/**
 * What is physically inside a bundle.
 *
 * A product with rows here is a combo pack: its own inventory row is ignored
 * for availability, and selling one moves the components instead. Without
 * this, a "pack of 3" deducted one unit of the pack and nothing of the shirts
 * in it, so stock read high until the shelf was empty.
 */
export const productComponents = pgTable(
  "product_components",
  {
    id: text("id").primaryKey().$defaultFn(createId),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    parentProductId: text("parent_product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    componentProductId: text("component_product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    quantity: integer("quantity").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("product_components_parent_component_unique").on(
      table.parentProductId,
      table.componentProductId
    ),
    index("product_components_tenant_parent_idx").on(
      table.tenantId,
      table.parentProductId
    ),
    index("product_components_tenant_component_idx").on(
      table.tenantId,
      table.componentProductId
    ),
  ]
);
