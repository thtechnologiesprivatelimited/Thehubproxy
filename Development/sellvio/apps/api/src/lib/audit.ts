import { getDb } from "./db";
import { auditLogs } from "@repo/db/schema";

export async function logActivity(
  tenantId: string,
  userId: string,
  userName: string,
  action: string,
  entity: string,
  entityId?: string,
  details?: Record<string, any>
) {
  const db = getDb();
  await db
    .insert(auditLogs)
    .values({
      tenantId,
      userId,
      userName,
      action,
      entity,
      entityId,
      details,
    })
    .catch((err) => {
      console.error(`[AuditLog] Failed to log ${action} on ${entity}:`, err instanceof Error ? err.message : err);
    });
}
