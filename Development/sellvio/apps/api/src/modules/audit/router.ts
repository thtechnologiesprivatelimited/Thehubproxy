import { z } from "zod";
import { eq, desc, sql } from "drizzle-orm";
import { router, protectedProcedure } from "../../lib/trpc";
import { auditLogs } from "@repo/db/schema";

export const auditRouter = router({
  list: protectedProcedure
    .input(
      z.object({
        page: z.number().min(1).default(1),
        pageSize: z.number().min(1).max(100).default(30),
      })
    )
    .query(async ({ ctx, input }) => {
      const { page, pageSize } = input;
      const [data, countResult] = await Promise.all([
        ctx.db
          .select()
          .from(auditLogs)
          .where(eq(auditLogs.tenantId, ctx.tenantId))
          .orderBy(desc(auditLogs.createdAt))
          .limit(pageSize)
          .offset((page - 1) * pageSize),
        ctx.db
          .select({ count: sql<number>`count(*)::int` })
          .from(auditLogs)
          .where(eq(auditLogs.tenantId, ctx.tenantId)),
      ]);
      return {
        data,
        total: countResult[0]?.count ?? 0,
        page,
        pageSize,
      };
    }),
});
