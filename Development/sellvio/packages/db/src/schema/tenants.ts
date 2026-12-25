import {
  pgTable,
  text,
  timestamp,
  integer,
  pgEnum,
  boolean,
} from "drizzle-orm/pg-core";
import { createId } from "../utils";

export const planEnum = pgEnum("plan", [
  "free",
  "starter",
  "growth",
  "professional",
  "enterprise",
  "trial",
  "scale",
]);

export const tenants = pgTable("tenants", {
  id: text("id").primaryKey().$defaultFn(createId),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  gstNumber: text("gst_number"),
  pan: text("pan"),
  phone: text("phone"),
  email: text("email"),
  address: text("address"),
  city: text("city"),
  state: text("state"),
  pincode: text("pincode"),
  logo: text("logo"),
  plan: planEnum("plan").notNull().default("trial"),
  monthlyOrderLimit: integer("monthly_order_limit").notNull().default(200),
  currentMonthOrders: integer("current_month_orders").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  onboardingCompleted: boolean("onboarding_completed")
    .notNull()
    .default(false),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});
