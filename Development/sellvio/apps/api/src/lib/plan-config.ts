export type PlanId =
  | "trial"
  | "starter"
  | "growth"
  | "professional"
  | "scale"
  | "enterprise";

export interface PlanConfig {
  id: PlanId;
  name: string;
  price: number; // INR per month
  limits: {
    ordersPerMonth: number;
    products: number;
    teamMembers: number;
    warehouses: number;
  };
}

export const PLANS: Record<PlanId, PlanConfig> = {
  /**
   * Fourteen days of the whole product, then it stops.
   *
   * Replaces a free-forever tier that handed out 200 orders a month — four
   * times what Zoho Inventory gives away — to exactly the sellers we mean to
   * charge. Proving the product is worth doing; funding someone's operation
   * indefinitely is not.
   */
  trial: {
    id: "trial",
    name: "Trial",
    price: 0,
    limits: { ordersPerMonth: 2000, products: 5000, teamMembers: 3, warehouses: 2 },
  },
  starter: {
    id: "starter",
    name: "Starter",
    price: 999,
    limits: { ordersPerMonth: 750, products: 5000, teamMembers: 3, warehouses: 2 },
  },
  growth: {
    id: "growth",
    name: "Growth",
    price: 2499,
    limits: { ordersPerMonth: 3000, products: 25000, teamMembers: 5, warehouses: 5 },
  },
  professional: {
    id: "professional",
    name: "Professional",
    price: 4999,
    limits: { ordersPerMonth: 7500, products: 50000, teamMembers: 10, warehouses: 8 },
  },
  /**
   * The tier that used to be "unlimited" for 4,999. An unlimited flat fee
   * means the sellers who cost the most to serve pay the least, and it reads
   * as a toy to anyone running real volume.
   */
  scale: {
    id: "scale",
    name: "Scale",
    price: 7999,
    limits: { ordersPerMonth: 15000, products: 100000, teamMembers: 15, warehouses: 15 },
  },
  enterprise: {
    id: "enterprise",
    name: "Enterprise",
    price: 0, // Custom pricing
    limits: { ordersPerMonth: 999999, products: 999999, teamMembers: 50, warehouses: 999999 },
  },
};


export function getPlanConfig(plan: string): PlanConfig {
  return PLANS[plan as PlanId] || PLANS.trial;
}

export function getPlanLimit(plan: string, limitKey: keyof PlanConfig["limits"]): number {
  return getPlanConfig(plan).limits[limitKey];
}

export function isUnlimited(limit: number): boolean {
  return limit >= 999999;
}

export async function getPlanConfigFromDb(planId: string): Promise<PlanConfig | null> {
  try {
    const { getDb } = await import("./db");
    const db = getDb();
    const pricing = await db.query.planPricing.findFirst({
      where: (p, { eq: e }) => e(p.planId, planId),
    });
    if (pricing) {
      return {
        id: pricing.planId as PlanId,
        name: pricing.name,
        price: pricing.price,
        limits: {
          ordersPerMonth: pricing.ordersPerMonth,
          products: pricing.products,
          teamMembers: pricing.teamMembers,
          warehouses: pricing.warehouses,
        },
      };
    }
  } catch {
    // Fall through to return null
  }
  return null;
}
