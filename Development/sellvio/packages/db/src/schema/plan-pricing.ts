import {
  pgTable,
  text,
  integer,
  timestamp,
  boolean,
} from "drizzle-orm/pg-core";
import { createId } from "../utils";

export const planPricing = pgTable("plan_pricing", {
  id: text("id").primaryKey().$defaultFn(createId),
  planId: text("plan_id").notNull().unique(), // "free", "starter", "growth", "professional"
  name: text("name").notNull(),
  price: integer("price").notNull(), // INR per month
  ordersPerMonth: integer("orders_per_month").notNull(),
  products: integer("products").notNull(),
  teamMembers: integer("team_members").notNull(),
  warehouses: integer("warehouses").notNull(),
  isActive: boolean("is_active").notNull().default(true),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});
