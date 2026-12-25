export const PLANS = {
  starter: { name: "Starter", price: 999, orders: 750, products: 5000, team: 3, warehouses: 2 },
  growth: { name: "Growth", price: 2499, orders: 3000, products: 25000, team: 5, warehouses: 5 },
  professional: { name: "Professional", price: 4999, orders: 7500, products: 50000, team: 10, warehouses: 8 },
  scale: { name: "Scale", price: 7999, orders: 15000, products: 100000, team: 15, warehouses: 15 },
} as const;

export type PlanId = keyof typeof PLANS;

export function formatLimit(value: number | string): string {
  if (value === "Unlimited") return "Unlimited";
  if (typeof value === "number") return value.toLocaleString("en-IN");
  return String(value);
}
