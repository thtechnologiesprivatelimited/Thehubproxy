import { z } from "zod";
import { eq, and, desc, sql, gte, ilike, or } from "drizzle-orm";
import { router } from "../../lib/trpc";
import { superAdminProcedure, protectedProcedure } from "../../lib/trpc";
import { tenants, users, orders, channels, products, announcements, auditLogs, sessions, accounts, planPricing } from "@repo/db/schema";
import { logActivity } from "../../lib/audit";
import { PLANS } from "../../lib/plan-config";

export const adminRouter = router({
  tenants: router({
    // List all tenants with stats
    list: superAdminProcedure
      .input(z.object({
        page: z.number().min(1).default(1),
        pageSize: z.number().min(1).max(100).default(20),
        plan: z.string().optional(),
        status: z.enum(["all", "pending", "active", "inactive"]).optional(),
        search: z.string().optional(),
      }))
      .query(async ({ ctx, input }) => {
        const { page, pageSize, plan, status, search } = input;
        const offset = (page - 1) * pageSize;

        const conditions = [];
        if (plan) conditions.push(eq(tenants.plan, plan as any));
        if (status === "pending") {
          conditions.push(eq(tenants.isActive, false));
          conditions.push(sql`${tenants.approvedAt} IS NULL`);
        } else if (status === "active") {
          conditions.push(eq(tenants.isActive, true));
        } else if (status === "inactive") {
          conditions.push(eq(tenants.isActive, false));
          conditions.push(sql`${tenants.approvedAt} IS NOT NULL`);
        }
        if (search) {
          conditions.push(or(
            ilike(tenants.name, `%${search}%`),
            ilike(tenants.email, `%${search}%`),
            ilike(tenants.slug, `%${search}%`)
          ));
        }

        const where = conditions.length > 0 ? and(...conditions) : undefined;

        const [data, countResult] = await Promise.all([
          ctx.db.select().from(tenants).where(where).orderBy(desc(tenants.createdAt)).limit(pageSize).offset(offset),
          ctx.db.select({ count: sql<number>`count(*)` }).from(tenants).where(where),
        ]);

        // Get order counts and channel counts for each tenant
        const enriched = await Promise.all(data.map(async (tenant) => {
          const [orderCount, channelCount, userCount] = await Promise.all([
            ctx.db.select({ count: sql<number>`count(*)` }).from(orders).where(eq(orders.tenantId, tenant.id)),
            ctx.db.select({ count: sql<number>`count(*)` }).from(channels).where(eq(channels.tenantId, tenant.id)),
            ctx.db.select({ count: sql<number>`count(*)` }).from(users).where(eq(users.tenantId, tenant.id)),
          ]);
          return {
            ...tenant,
            orderCount: Number(orderCount[0]?.count ?? 0),
            channelCount: Number(channelCount[0]?.count ?? 0),
            userCount: Number(userCount[0]?.count ?? 0),
          };
        }));

        return {
          data: enriched,
          total: Number(countResult[0]?.count ?? 0),
          page,
          pageSize,
          totalPages: Math.ceil(Number(countResult[0]?.count ?? 0) / pageSize),
        };
      }),

    // Get single tenant detail
    getById: superAdminProcedure
      .input(z.object({ tenantId: z.string() }))
      .query(async ({ ctx, input }) => {
        const tenant = await ctx.db.query.tenants.findFirst({
          where: (t, { eq: e }) => e(t.id, input.tenantId),
        });
        if (!tenant) return null;

        const [orderCount, productCount, channelList, userList, revenueResult] = await Promise.all([
          ctx.db.select({ count: sql<number>`count(*)` }).from(orders).where(eq(orders.tenantId, input.tenantId)),
          ctx.db.select({ count: sql<number>`count(*)` }).from(products).where(eq(products.tenantId, input.tenantId)),
          ctx.db.select().from(channels).where(eq(channels.tenantId, input.tenantId)),
          ctx.db.select({ id: users.id, name: users.name, email: users.email, role: users.role, isActive: users.isActive }).from(users).where(eq(users.tenantId, input.tenantId)),
          ctx.db.select({ total: sql<number>`coalesce(sum(${orders.totalAmount}::numeric), 0)` }).from(orders).where(and(eq(orders.tenantId, input.tenantId), eq(orders.status, "delivered"))),
        ]);

        return {
          ...tenant,
          orderCount: Number(orderCount[0]?.count ?? 0),
          productCount: Number(productCount[0]?.count ?? 0),
          channels: channelList,
          users: userList,
          totalRevenue: Number(revenueResult[0]?.total ?? 0),
        };
      }),

    // Toggle tenant active status
    toggle: superAdminProcedure
      .input(z.object({ tenantId: z.string() }))
      .mutation(async ({ ctx, input }) => {
        const tenant = await ctx.db.query.tenants.findFirst({
          where: (t, { eq: e }) => e(t.id, input.tenantId),
        });
        if (!tenant) return null;

        const updates: Record<string, unknown> = { isActive: !tenant.isActive };
        if (!tenant.isActive && !tenant.approvedAt) {
          updates.approvedAt = new Date(); // First-time approval
        }

        const [result] = await ctx.db.update(tenants)
          .set(updates)
          .where(eq(tenants.id, input.tenantId))
          .returning();

        // Audit log
        logActivity(
          tenant.id,
          ctx.userId!,
          "Super Admin",
          "admin.seller.toggled",
          "admin",
          tenant.id,
          { sellerName: tenant.name, newStatus: !tenant.isActive ? "active" : "inactive" }
        );

        return result;
      }),

    // Update tenant plan
    updatePlan: superAdminProcedure
      .input(z.object({
        tenantId: z.string(),
        plan: z.enum(["free", "starter", "growth", "professional", "enterprise"]),
        monthlyOrderLimit: z.number().optional(),
      }))
      .mutation(async ({ ctx, input }) => {
        const limits: Record<string, number> = {
          free: 200, starter: 1000, growth: 5000, professional: 999999, enterprise: 999999,
        };

        const tenant = await ctx.db.query.tenants.findFirst({
          where: (t, { eq: e }) => e(t.id, input.tenantId),
        });

        const [result] = await ctx.db.update(tenants)
          .set({
            plan: input.plan,
            monthlyOrderLimit: input.monthlyOrderLimit || limits[input.plan] || 200,
          })
          .where(eq(tenants.id, input.tenantId))
          .returning();

        // Audit log
        logActivity(
          input.tenantId,
          ctx.userId!,
          "Super Admin",
          "admin.plan.changed",
          "admin",
          input.tenantId,
          { sellerName: tenant?.name, oldPlan: tenant?.plan, newPlan: input.plan }
        );

        return result;
      }),

    // Get orders for a specific tenant (cross-tenant)
    orders: superAdminProcedure
      .input(z.object({
        tenantId: z.string(),
        page: z.number().min(1).default(1),
        pageSize: z.number().min(1).max(100).default(20),
      }))
      .query(async ({ ctx, input }) => {
        const offset = (input.page - 1) * input.pageSize;
        const [data, countResult] = await Promise.all([
          ctx.db.select().from(orders).where(eq(orders.tenantId, input.tenantId)).orderBy(desc(orders.orderedAt)).limit(input.pageSize).offset(offset),
          ctx.db.select({ count: sql<number>`count(*)` }).from(orders).where(eq(orders.tenantId, input.tenantId)),
        ]);
        return {
          data,
          total: Number(countResult[0]?.count ?? 0),
          page: input.page,
          pageSize: input.pageSize,
          totalPages: Math.ceil(Number(countResult[0]?.count ?? 0) / input.pageSize),
        };
      }),

    // Get channels for a specific tenant
    channels: superAdminProcedure
      .input(z.object({ tenantId: z.string() }))
      .query(async ({ ctx, input }) => {
        return ctx.db.select().from(channels).where(eq(channels.tenantId, input.tenantId));
      }),

    // View seller's products
    products: superAdminProcedure
      .input(z.object({
        tenantId: z.string(),
        page: z.number().min(1).default(1),
        pageSize: z.number().min(1).max(100).default(20),
      }))
      .query(async ({ ctx, input }) => {
        const offset = (input.page - 1) * input.pageSize;
        const [data, countResult] = await Promise.all([
          ctx.db.select().from(products).where(eq(products.tenantId, input.tenantId))
            .orderBy(desc(products.createdAt)).limit(input.pageSize).offset(offset),
          ctx.db.select({ count: sql<number>`count(*)::int` }).from(products).where(eq(products.tenantId, input.tenantId)),
        ]);
        return {
          data,
          total: countResult[0]?.count ?? 0,
          page: input.page,
          pageSize: input.pageSize,
          totalPages: Math.ceil((countResult[0]?.count ?? 0) / input.pageSize),
        };
      }),

    // Delete seller
    delete: superAdminProcedure
      .input(z.object({ tenantId: z.string() }))
      .mutation(async ({ ctx, input }) => {
        const tenant = await ctx.db.query.tenants.findFirst({
          where: (t, { eq: e }) => e(t.id, input.tenantId),
        });

        // Audit log before delete
        logActivity(
          input.tenantId,
          ctx.userId!,
          "Super Admin",
          "admin.seller.deleted",
          "admin",
          input.tenantId,
          { sellerName: tenant?.name, sellerEmail: tenant?.email }
        );

        await ctx.db.delete(tenants).where(eq(tenants.id, input.tenantId));
        return { success: true };
      }),

    // Export sellers CSV
    exportCsv: superAdminProcedure.query(async ({ ctx }) => {
      const allTenants = await ctx.db.select().from(tenants).orderBy(desc(tenants.createdAt));

      const headers = "Name,Email,Plan,Status,Orders,Channels,Joined";
      const rows = await Promise.all(allTenants.map(async (t) => {
        const [orderCount] = await ctx.db.select({ count: sql<number>`count(*)::int` }).from(orders).where(eq(orders.tenantId, t.id));
        const [channelCount] = await ctx.db.select({ count: sql<number>`count(*)::int` }).from(channels).where(eq(channels.tenantId, t.id));
        const status = t.isActive ? "Active" : (t.approvedAt ? "Inactive" : "Pending");
        return `"${t.name}","${t.email || ""}","${t.plan}","${status}","${orderCount?.count ?? 0}","${channelCount?.count ?? 0}","${new Date(t.createdAt).toISOString().split("T")[0]}"`;
      }));

      return headers + "\n" + rows.join("\n");
    }),

    // Impersonate seller (returns seller info for admin viewing)
    impersonate: superAdminProcedure
      .input(z.object({ tenantId: z.string() }))
      .mutation(async ({ ctx, input }) => {
        const tenant = await ctx.db.query.tenants.findFirst({
          where: (t, { eq: e }) => e(t.id, input.tenantId),
          columns: { id: true, name: true, email: true },
        });
        if (!tenant) return { error: "Seller not found" };

        const user = await ctx.db.query.users.findFirst({
          where: (u, { eq: e, and: a }) => a(e(u.tenantId, input.tenantId), e(u.role, "owner")),
        });

        logActivity(
          "system",
          ctx.userId!,
          "Super Admin",
          "admin.tenant.viewed_as",
          "admin",
          input.tenantId,
          { tenantName: tenant.name }
        );

        return {
          userId: user?.id ?? null,
          tenantId: tenant.id,
          name: tenant.name,
          email: user?.email ?? tenant.email,
        };
      }),

    // Force logout a user (invalidate all sessions)
    forceLogout: superAdminProcedure
      .input(z.object({ userId: z.string() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.db.delete(sessions).where(eq(sessions.userId, input.userId));

        logActivity(
          "system",
          ctx.userId!,
          "Super Admin",
          "admin.user.force_logout",
          "admin",
          input.userId,
          { targetUserId: input.userId }
        );

        return { success: true };
      }),

    // Reset password for a user
    resetPassword: superAdminProcedure
      .input(z.object({ userId: z.string(), newPassword: z.string().min(8) }))
      .mutation(async ({ ctx, input }) => {
        // Must use Better Auth's own hasher (scrypt, salt-prefixed). Writing a
        // bare sha256 here stored a hash the login path cannot parse, which
        // locked the seller out permanently instead of resetting them.
        const { hashPassword } = await import("better-auth/crypto");
        const hash = await hashPassword(input.newPassword);

        await ctx.db.update(accounts)
          .set({ password: hash })
          .where(and(eq(accounts.userId, input.userId), eq(accounts.providerId, "credential")));

        // Invalidate all sessions to force re-login
        await ctx.db.delete(sessions).where(eq(sessions.userId, input.userId));

        logActivity(
          "system",
          ctx.userId!,
          "Super Admin",
          "admin.user.password_reset",
          "admin",
          input.userId,
          { targetUserId: input.userId }
        );

        return { success: true };
      }),

    // Billing history for a tenant
    billingHistory: superAdminProcedure
      .input(z.object({ tenantId: z.string() }))
      .query(async ({ ctx, input }) => {
        const planChanges = await ctx.db.select().from(auditLogs)
          .where(and(
            eq(auditLogs.tenantId, input.tenantId),
            sql`${auditLogs.action} LIKE '%plan%'`
          ))
          .orderBy(desc(auditLogs.createdAt));

        const tenant = await ctx.db.query.tenants.findFirst({
          where: (t, { eq: e }) => e(t.id, input.tenantId),
        });

        return {
          currentPlan: tenant?.plan || "free",
          planChanges,
        };
      }),
  }),

  // Reset all tenants' monthly order counters (manual trigger for admin)
  resetMonthlyCounters: superAdminProcedure
    .mutation(async ({ ctx }) => {
      await ctx.db.update(tenants).set({ currentMonthOrders: 0 });
      return { success: true };
    }),

  // Signup trends
  signupTrends: superAdminProcedure
    .input(z.object({ days: z.number().default(30) }))
    .query(async ({ ctx, input }) => {
      const since = new Date();
      since.setDate(since.getDate() - input.days);

      const results = await ctx.db.select({
        date: sql<string>`date_trunc('day', ${tenants.createdAt})::date::text`,
        count: sql<number>`count(*)::int`,
      })
      .from(tenants)
      .where(gte(tenants.createdAt, since))
      .groupBy(sql`date_trunc('day', ${tenants.createdAt})`)
      .orderBy(sql`date_trunc('day', ${tenants.createdAt})`);

      return results;
    }),

  // Admin audit logs
  auditLog: superAdminProcedure
    .input(z.object({
      page: z.number().min(1).default(1),
      pageSize: z.number().min(1).max(100).default(20),
    }))
    .query(async ({ ctx, input }) => {
      const offset = (input.page - 1) * input.pageSize;

      const [data, countResult] = await Promise.all([
        ctx.db.select().from(auditLogs)
          .where(sql`${auditLogs.action} LIKE 'admin.%'`)
          .orderBy(desc(auditLogs.createdAt))
          .limit(input.pageSize)
          .offset(offset),
        ctx.db.select({ count: sql<number>`count(*)` }).from(auditLogs)
          .where(sql`${auditLogs.action} LIKE 'admin.%'`),
      ]);

      return {
        data,
        total: Number(countResult[0]?.count ?? 0),
        page: input.page,
        pageSize: input.pageSize,
        totalPages: Math.ceil(Number(countResult[0]?.count ?? 0) / input.pageSize),
      };
    }),

  metrics: router({
    overview: superAdminProcedure.query(async ({ ctx }) => {
      const [
        totalTenants, activeTenants, totalOrders, totalRevenue,
        freeCount, starterCount, growthCount, proCount,
        todaySignups, todayOrders,
      ] = await Promise.all([
        ctx.db.select({ count: sql<number>`count(*)` }).from(tenants),
        ctx.db.select({ count: sql<number>`count(*)` }).from(tenants).where(eq(tenants.isActive, true)),
        ctx.db.select({ count: sql<number>`count(*)` }).from(orders),
        ctx.db.select({ total: sql<number>`coalesce(sum(${orders.totalAmount}::numeric), 0)` }).from(orders),
        ctx.db.select({ count: sql<number>`count(*)` }).from(tenants).where(eq(tenants.plan, "free")),
        ctx.db.select({ count: sql<number>`count(*)` }).from(tenants).where(eq(tenants.plan, "starter")),
        ctx.db.select({ count: sql<number>`count(*)` }).from(tenants).where(eq(tenants.plan, "growth")),
        ctx.db.select({ count: sql<number>`count(*)` }).from(tenants).where(eq(tenants.plan, "professional")),
        ctx.db.select({ count: sql<number>`count(*)` }).from(tenants).where(gte(tenants.createdAt, new Date(new Date().setHours(0,0,0,0)))),
        ctx.db.select({ count: sql<number>`count(*)` }).from(orders).where(gte(orders.createdAt, new Date(new Date().setHours(0,0,0,0)))),
      ]);

      return {
        totalTenants: Number(totalTenants[0]?.count ?? 0),
        activeTenants: Number(activeTenants[0]?.count ?? 0),
        totalOrders: Number(totalOrders[0]?.count ?? 0),
        totalRevenue: Number(totalRevenue[0]?.total ?? 0),
        todaySignups: Number(todaySignups[0]?.count ?? 0),
        todayOrders: Number(todayOrders[0]?.count ?? 0),
        planDistribution: {
          free: Number(freeCount[0]?.count ?? 0),
          starter: Number(starterCount[0]?.count ?? 0),
          growth: Number(growthCount[0]?.count ?? 0),
          professional: Number(proCount[0]?.count ?? 0),
        },
      };
    }),
  }),

  health: router({
    errors: superAdminProcedure.query(async ({ ctx }) => {
      const errorChannels = await ctx.db.select({
        channel: channels,
        tenantName: tenants.name,
        tenantEmail: tenants.email,
      })
      .from(channels)
      .innerJoin(tenants, eq(channels.tenantId, tenants.id))
      .where(eq(channels.status, "error"))
      .orderBy(desc(channels.updatedAt))
      .limit(50);

      // Flatten to the shape the admin health page renders
      return errorChannels.map(({ channel, tenantName }) => ({
        id: channel.id,
        sellerName: tenantName,
        channelType: channel.type,
        channelName: channel.name,
        lastError: channel.lastError || "Unknown error",
        updatedAt: channel.updatedAt,
      }));
    }),

    slaBreaches: superAdminProcedure.query(async ({ ctx }) => {
      const now = new Date();
      const breached = await ctx.db.select({
        order: orders,
        tenantName: tenants.name,
      })
      .from(orders)
      .innerJoin(tenants, eq(orders.tenantId, tenants.id))
      .where(and(
        sql`${orders.slaDeadline} IS NOT NULL`,
        sql`${orders.slaDeadline} < ${now}`,
        sql`${orders.status} NOT IN ('delivered', 'cancelled', 'returned')`,
      ))
      .orderBy(orders.slaDeadline)
      .limit(50);

      // Flatten to the shape the admin health page renders
      return breached.map(({ order, tenantName }) => ({
        id: order.id,
        sellerName: tenantName,
        orderNumber: order.orderNumber,
        slaDeadline: order.slaDeadline,
        status: order.status,
        daysOverdue: order.slaDeadline
          ? Math.max(0, Math.floor((now.getTime() - new Date(order.slaDeadline).getTime()) / 86_400_000))
          : 0,
      }));
    }),

    inactive: superAdminProcedure.query(async ({ ctx }) => {
      const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

      const inactive = await ctx.db.select()
        .from(tenants)
        .where(and(
          eq(tenants.isActive, true),
          sql`${tenants.id} NOT IN (
            SELECT DISTINCT tenant_id FROM orders
            WHERE created_at > ${thirtyDaysAgo}
          )`,
        ))
        .orderBy(desc(tenants.createdAt))
        .limit(50);

      // The page shows a "last active" column; updatedAt is the closest signal we track
      return inactive.map((t) => ({ ...t, lastActiveAt: t.updatedAt }));
    }),
  }),

  announcements: router({
    // List all announcements (admin)
    list: superAdminProcedure.query(async ({ ctx }) => {
      return ctx.db.select().from(announcements).orderBy(desc(announcements.createdAt));
    }),

    // Create announcement
    create: superAdminProcedure
      .input(z.object({
        title: z.string().min(1),
        message: z.string().min(1),
        type: z.enum(["info", "warning", "maintenance", "feature"]).default("info"),
        expiresAt: z.string().nullable().optional(),
      }))
      .mutation(async ({ ctx, input }) => {
        const [result] = await ctx.db.insert(announcements).values({
          title: input.title,
          message: input.message,
          type: input.type,
          createdBy: ctx.userId!,
          expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
        }).returning();
        return result;
      }),

    // Toggle announcement active status
    toggle: superAdminProcedure
      .input(z.object({ id: z.string() }))
      .mutation(async ({ ctx, input }) => {
        const announcement = await ctx.db.query.announcements.findFirst({
          where: (a, { eq: e }) => e(a.id, input.id),
        });
        if (!announcement) return null;

        const [result] = await ctx.db.update(announcements)
          .set({ isActive: !announcement.isActive })
          .where(eq(announcements.id, input.id))
          .returning();
        return result;
      }),

    // Delete announcement
    delete: superAdminProcedure
      .input(z.object({ id: z.string() }))
      .mutation(async ({ ctx, input }) => {
        await ctx.db.delete(announcements).where(eq(announcements.id, input.id));
        return { success: true };
      }),

    // Active announcements (for seller dashboard)
    active: protectedProcedure.query(async ({ ctx }) => {
      return ctx.db.select().from(announcements)
        .where(and(
          eq(announcements.isActive, true),
          or(
            sql`${announcements.expiresAt} IS NULL`,
            gte(announcements.expiresAt, new Date())
          )
        ))
        .orderBy(desc(announcements.createdAt));
    }),
  }),

  // Plan pricing management
  pricing: router({
    list: superAdminProcedure.query(async ({ ctx }) => {
      return ctx.db.select().from(planPricing).orderBy(planPricing.price);
    }),

    update: superAdminProcedure
      .input(z.object({
        planId: z.string(),
        name: z.string().optional(),
        price: z.number().optional(),
        ordersPerMonth: z.number().optional(),
        products: z.number().optional(),
        teamMembers: z.number().optional(),
        warehouses: z.number().optional(),
      }))
      .mutation(async ({ ctx, input }) => {
        const { planId, ...data } = input;

        // Filter out undefined values
        const updates: Record<string, unknown> = {};
        if (data.name !== undefined) updates.name = data.name;
        if (data.price !== undefined) updates.price = data.price;
        if (data.ordersPerMonth !== undefined) updates.ordersPerMonth = data.ordersPerMonth;
        if (data.products !== undefined) updates.products = data.products;
        if (data.teamMembers !== undefined) updates.teamMembers = data.teamMembers;
        if (data.warehouses !== undefined) updates.warehouses = data.warehouses;

        await ctx.db.update(planPricing).set(updates).where(eq(planPricing.planId, planId));

        logActivity(
          "system",
          ctx.userId!,
          "Super Admin",
          "admin.pricing.updated",
          "admin",
          planId,
          { planId, changes: updates }
        );

        return { success: true };
      }),

    seed: superAdminProcedure.mutation(async ({ ctx }) => {
      for (const plan of Object.values(PLANS)) {
        const existing = await ctx.db.query.planPricing.findFirst({
          where: (p, { eq: e }) => e(p.planId, plan.id),
        });
        if (!existing) {
          await ctx.db.insert(planPricing).values({
            planId: plan.id,
            name: plan.name,
            price: plan.price,
            ordersPerMonth: plan.limits.ordersPerMonth,
            products: plan.limits.products,
            teamMembers: plan.limits.teamMembers,
            warehouses: plan.limits.warehouses,
          });
        }
      }
      return { success: true };
    }),
  }),
});
