import { getDb } from "./db";
import { featureFlags } from "@repo/db/schema";

// Default features with plan access
const DEFAULT_FEATURES = [
  // Channels
  { key: "channels.shopify", name: "Shopify", category: "channels", free: true, starter: true, growth: true, pro: true },
  { key: "channels.amazon", name: "Amazon", category: "channels", free: false, starter: true, growth: true, pro: true },
  { key: "channels.flipkart", name: "Flipkart", category: "channels", free: false, starter: true, growth: true, pro: true },
  { key: "channels.meesho", name: "Meesho", category: "channels", free: false, starter: true, growth: true, pro: true },
  { key: "channels.woocommerce", name: "WooCommerce", category: "channels", free: false, starter: true, growth: true, pro: true },
  { key: "channels.ondc", name: "ONDC", category: "channels", free: true, starter: true, growth: true, pro: true },

  // Operations
  { key: "ops.focus_mode", name: "Focus Mode", category: "operations", free: false, starter: true, growth: true, pro: true },
  { key: "ops.bulk_operations", name: "Bulk Operations", category: "operations", free: false, starter: true, growth: true, pro: true },
  { key: "ops.csv_import", name: "CSV Import/Export", category: "operations", free: true, starter: true, growth: true, pro: true },
  { key: "ops.barcode", name: "Barcode System", category: "operations", free: false, starter: true, growth: true, pro: true },
  { key: "ops.purchase_orders", name: "Purchase Orders", category: "operations", free: false, starter: false, growth: true, pro: true },

  // Shipping
  { key: "shipping.shiprocket", name: "Shiprocket Shipping", category: "shipping", free: true, starter: true, growth: true, pro: true },
  { key: "shipping.cod_management", name: "COD Management", category: "shipping", free: true, starter: true, growth: true, pro: true },
  { key: "shipping.ndr", name: "NDR Management", category: "shipping", free: false, starter: true, growth: true, pro: true },

  // Analytics
  { key: "analytics.basic", name: "Basic Analytics", category: "analytics", free: true, starter: true, growth: true, pro: true },
  { key: "analytics.advanced", name: "Advanced Analytics", category: "analytics", free: false, starter: false, growth: true, pro: true },
  { key: "analytics.export", name: "Export Reports", category: "analytics", free: false, starter: true, growth: true, pro: true },

  // Integrations
  { key: "integrations.tally", name: "Tally Export", category: "integrations", free: false, starter: false, growth: true, pro: true },
  { key: "integrations.whatsapp", name: "WhatsApp Notifications", category: "integrations", free: false, starter: false, growth: true, pro: true },

  // Team
  { key: "team.multi_user", name: "Multi-User", category: "team", free: false, starter: true, growth: true, pro: true },
  { key: "team.roles", name: "Role-Based Access", category: "team", free: false, starter: true, growth: true, pro: true },

  // Billing
  { key: "billing.api_access", name: "API Access", category: "billing", free: true, starter: true, growth: true, pro: true },
  { key: "billing.multi_warehouse", name: "Multi-Warehouse", category: "billing", free: false, starter: false, growth: true, pro: true },
];

// Seed features if they don't exist
export async function seedFeatureFlags() {
  const db = getDb();
  for (const f of DEFAULT_FEATURES) {
    const existing = await db.query.featureFlags.findFirst({
      where: (ff, { eq: e }) => e(ff.key, f.key),
    });
    if (!existing) {
      await db.insert(featureFlags).values({
        key: f.key,
        name: f.name,
        category: f.category,
        freePlan: f.free,
        starterPlan: f.starter,
        growthPlan: f.growth,
        professionalPlan: f.pro,
      });
    }
  }
}

// Check if a tenant has access to a feature
export async function hasFeature(
  tenantId: string,
  featureKey: string,
  plan: string
): Promise<boolean> {
  const db = getDb();

  // Check tenant-specific override first
  const override = await db.query.tenantFeatureOverrides.findFirst({
    where: (o, { eq: e, and: a }) =>
      a(e(o.tenantId, tenantId), e(o.featureKey, featureKey)),
  });
  if (override) return override.enabled;

  // Check plan-level access
  const flag = await db.query.featureFlags.findFirst({
    where: (ff, { eq: e }) => e(ff.key, featureKey),
  });
  if (!flag || !flag.isActive) return false;

  switch (plan) {
    case "free":
      return flag.freePlan;
    case "starter":
      return flag.starterPlan;
    case "growth":
      return flag.growthPlan;
    case "professional":
      return flag.professionalPlan;
    case "enterprise":
      return true; // Enterprise gets everything
    default:
      return false;
  }
}

// Get all features for a tenant (with overrides applied)
export async function getTenantFeatures(
  tenantId: string,
  plan: string
): Promise<
  Array<{
    key: string;
    name: string;
    category: string;
    enabled: boolean;
    limit?: number | null;
  }>
> {
  const db = getDb();

  const allFlags = await db.select().from(featureFlags);
  const overrides = await db.query.tenantFeatureOverrides.findMany({
    where: (o, { eq: e }) => e(o.tenantId, tenantId),
  });

  const overrideMap = new Map(overrides.map((o) => [o.featureKey, o]));

  return allFlags.map((flag) => {
    const override = overrideMap.get(flag.key);

    let enabled: boolean;
    let limit: number | null = null;

    if (override) {
      enabled = override.enabled;
      limit = override.customLimit;
    } else {
      switch (plan) {
        case "free":
          enabled = flag.freePlan;
          limit = flag.freeLimit;
          break;
        case "starter":
          enabled = flag.starterPlan;
          limit = flag.starterLimit;
          break;
        case "growth":
          enabled = flag.growthPlan;
          limit = flag.growthLimit;
          break;
        case "professional":
          enabled = flag.professionalPlan;
          limit = flag.professionalLimit;
          break;
        case "enterprise":
          enabled = true;
          break;
        default:
          enabled = false;
      }
    }

    return {
      key: flag.key,
      name: flag.name,
      category: flag.category,
      enabled: flag.isActive && enabled,
      limit,
    };
  });
}
