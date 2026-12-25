import { checkOrderLimit as check } from "./plan-limits";

export async function checkOrderLimit(tenantId: string) {
  return check(tenantId);
}

export async function incrementOrderCount(_tenantId: string): Promise<void> {
  // No longer needed — we count orders directly from the orders table
  // Keeping for backward compatibility but it's a no-op
}
