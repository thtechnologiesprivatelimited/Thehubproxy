import {
  pgTable,
  text,
  boolean,
  integer,
  timestamp,
} from "drizzle-orm/pg-core";
import { createId } from "../utils";

// Global feature definitions + per-plan defaults
export const featureFlags = pgTable("feature_flags", {
  id: text("id").primaryKey().$defaultFn(createId),
  key: text("key").notNull().unique(), // e.g., "channels.shopify", "bulk_operations", "focus_mode"
  name: text("name").notNull(), // "Shopify Integration"
  description: text("description"),
  category: text("category").notNull(), // "channels", "operations", "analytics", "shipping"

  // Per-plan access
  freePlan: boolean("free_plan").notNull().default(false),
  starterPlan: boolean("starter_plan").notNull().default(false),
  growthPlan: boolean("growth_plan").notNull().default(true),
  professionalPlan: boolean("professional_plan").notNull().default(true),

  // Limits per plan (null = unlimited)
  freeLimit: integer("free_limit"),
  starterLimit: integer("starter_limit"),
  growthLimit: integer("growth_limit"),
  professionalLimit: integer("professional_limit"),

  isActive: boolean("is_active").notNull().default(true), // Global kill switch
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

// Per-tenant overrides (admin can grant/revoke features for specific sellers)
export const tenantFeatureOverrides = pgTable("tenant_feature_overrides", {
  id: text("id").primaryKey().$defaultFn(createId),
  tenantId: text("tenant_id").notNull(),
  featureKey: text("feature_key").notNull(),
  enabled: boolean("enabled").notNull(), // true = force enable, false = force disable
  customLimit: integer("custom_limit"),
  reason: text("reason"), // "Beta tester", "Enterprise deal", etc.
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});
