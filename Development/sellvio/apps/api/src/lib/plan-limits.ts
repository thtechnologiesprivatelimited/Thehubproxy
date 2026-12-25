import { getDb } from "./db";
import { orders, products, warehouses } from "@repo/db/schema";
import { eq, and, gte, sql } from "drizzle-orm";
import { getPlanConfig, isUnlimited } from "./plan-config";

export type LimitCheck = {
  allowed: boolean;
  current: number;
  limit: number;
  unlimited: boolean;
  message?: string;
};

export async function checkOrderLimit(tenantId: string): Promise<LimitCheck> {
  const db = getDb();
  const tenant = await db.query.tenants.findFirst({
    where: (t, { eq: e }) => e(t.id, tenantId),
  });
  if (!tenant) return { allowed: false, current: 0, limit: 0, unlimited: false, message: "Tenant not found" };

  const config = getPlanConfig(tenant.plan);
  const limit = config.limits.ordersPerMonth;

  if (isUnlimited(limit)) return { allowed: true, current: 0, limit, unlimited: true };

  // Count orders this month
  const firstOfMonth = new Date();
  firstOfMonth.setDate(1);
  firstOfMonth.setHours(0, 0, 0, 0);

  const [result] = await db.select({ count: sql<number>`count(*)::int` })
    .from(orders)
    .where(and(eq(orders.tenantId, tenantId), gte(orders.createdAt, firstOfMonth)));

  const current = result?.count ?? 0;

  return {
    allowed: current < limit,
    current,
    limit,
    unlimited: false,
    message: current >= limit ? `Order limit reached (${current}/${limit}). Upgrade your plan.` : undefined,
  };
}

export async function checkProductLimit(tenantId: string): Promise<LimitCheck> {
  const db = getDb();
  const tenant = await db.query.tenants.findFirst({
    where: (t, { eq: e }) => e(t.id, tenantId),
  });
  if (!tenant) return { allowed: false, current: 0, limit: 0, unlimited: false };

  const config = getPlanConfig(tenant.plan);
  const limit = config.limits.products;

  if (isUnlimited(limit)) return { allowed: true, current: 0, limit, unlimited: true };

  const [result] = await db.select({ count: sql<number>`count(*)::int` })
    .from(products)
    .where(eq(products.tenantId, tenantId));

  const current = result?.count ?? 0;

  return {
    allowed: current < limit,
    current,
    limit,
    unlimited: false,
    message: current >= limit ? `Product limit reached (${current}/${limit}). Upgrade your plan.` : undefined,
  };
}

export async function checkWarehouseLimit(tenantId: string): Promise<LimitCheck> {
  const db = getDb();
  const tenant = await db.query.tenants.findFirst({
    where: (t, { eq: e }) => e(t.id, tenantId),
  });
  if (!tenant) return { allowed: false, current: 0, limit: 0, unlimited: false };

  const config = getPlanConfig(tenant.plan);
  const limit = config.limits.warehouses;

  if (isUnlimited(limit)) return { allowed: true, current: 0, limit, unlimited: true };

  const [result] = await db.select({ count: sql<number>`count(*)::int` })
    .from(warehouses)
    .where(eq(warehouses.tenantId, tenantId));

  const current = result?.count ?? 0;

  return {
    allowed: current < limit,
    current,
    limit,
    unlimited: false,
    message: current >= limit ? `Warehouse limit reached (${current}/${limit}). Upgrade your plan.` : undefined,
  };
}

export async function getUsageSummary(tenantId: string, plan: string) {
  const config = getPlanConfig(plan);
  const [orderCheck, productCheck, warehouseCheck] = await Promise.all([
    checkOrderLimit(tenantId),
    checkProductLimit(tenantId),
    checkWarehouseLimit(tenantId),
  ]);

  return {
    plan: config.name,
    price: config.price,
    orders: { current: orderCheck.current, limit: config.limits.ordersPerMonth, unlimited: isUnlimited(config.limits.ordersPerMonth) },
    products: { current: productCheck.current, limit: config.limits.products, unlimited: isUnlimited(config.limits.products) },
    warehouses: { current: warehouseCheck.current, limit: config.limits.warehouses, unlimited: isUnlimited(config.limits.warehouses) },
    teamMembers: { limit: config.limits.teamMembers },
  };
}
