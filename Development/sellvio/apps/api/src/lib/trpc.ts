import { initTRPC, TRPCError } from "@trpc/server";
import type { Context as HonoContext } from "hono";
import { getCookie } from "hono/cookie";
import type { Database } from "@repo/db";
import { getDb } from "./db";
import { auth } from "./auth";
import { hasPermission, type Permission, type UserRole } from "./permissions";

/** Cookie holding the tenant a super admin is currently viewing as. */
export const VIEW_AS_COOKIE = "sellvio_view_as";

export type TRPCContext = {
  db: Database;
  tenantId: string | null;
  userId: string | null;
  userRole: string | null;
  isSuperAdmin: boolean;
  /** Set when a super admin is scoped into a seller's account ("View as seller") */
  viewingAsTenantId: string | null;
  [key: string]: unknown;
};

export async function createContext(c: HonoContext): Promise<TRPCContext> {
  const db = getDb();
  const session = await auth.api.getSession({
    headers: c.req.raw.headers,
  });

  let tenantId: string | null = null;
  let isSuperAdmin = false;
  let userRole: string | null = null;
  if (session?.user?.id) {
    // Get tenantId, admin status, and role from our users table
    const user = await db.query.users.findFirst({
      where: (users, { eq }) => eq(users.id, session.user.id),
      columns: { tenantId: true, isSuperAdmin: true, role: true },
    });
    tenantId = user?.tenantId ?? null;
    isSuperAdmin = user?.isSuperAdmin ?? false;
    userRole = user?.role ?? null;
  }

  // "View as seller": a super admin can scope requests to another tenant. The
  // identity stays the admin's, so every action is still attributed to them in
  // the audit log — this only redirects which tenant's data is read/written.
  let viewingAsTenantId: string | null = null;
  const viewAs = getCookie(c, VIEW_AS_COOKIE);
  if (viewAs && isSuperAdmin) {
    viewingAsTenantId = viewAs;
    tenantId = viewAs;
  }

  return {
    db,
    tenantId,
    userId: session?.user?.id ?? null,
    userRole,
    isSuperAdmin,
    viewingAsTenantId,
  };
}

const t = initTRPC.context<TRPCContext>().create();

export const router = t.router;
export const publicProcedure = t.procedure;
export const middleware = t.middleware;

const isAuthenticated = middleware(async ({ ctx, next }) => {
  if (!ctx.userId || !ctx.tenantId) {
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: "You must be logged in to access this resource",
    });
  }
  return next({
    ctx: {
      ...ctx,
      userId: ctx.userId,
      tenantId: ctx.tenantId,
    },
  });
});

/**
 * A packer may only reach these procedures. Everything else is refused.
 *
 * This is an allowlist rather than a set of permission checks because most
 * routers still use protectedProcedure, which means "any signed-in member of
 * this tenant". Under that model a packer could call payments.stats for
 * revenue, or csv.exportOrders to download every buyer's name, phone and
 * address — defeating the field stripping entirely.
 *
 * Permission-gating every router properly is the real fix and a separate job.
 * Until then this fails closed: a new procedure is unreachable by a packer
 * until someone deliberately adds it here.
 */
const PACKER_ALLOWED = new Set([
  "auth.me",
  "orders.list",
  "orders.getById",
  "orders.statusHistory",
  "orders.markPacked",
  "capture.createUpload",
  "capture.confirm",
  "capture.markFailed",
  "capture.listByOrder",
  "capture.playbackUrl",
]);

const packerAllowlist = middleware(async ({ ctx, next, path }) => {
  if (ctx.userRole === "packer" && !PACKER_ALLOWED.has(path)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Not available for this role",
    });
  }
  return next();
});

export const protectedProcedure = t.procedure
  .use(isAuthenticated)
  .use(packerAllowlist);

// Owner or Admin only (can manage team, channels, settings)
const isOwnerOrAdmin = middleware(async ({ ctx, next }) => {
  if (!ctx.userId || !ctx.tenantId) {
    throw new TRPCError({ code: "UNAUTHORIZED" });
  }
  if (ctx.userRole !== "owner" && ctx.userRole !== "admin") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Owner or admin access required",
    });
  }
  return next({ ctx: { ...ctx, userId: ctx.userId, tenantId: ctx.tenantId } });
});

export const ownerProcedure = t.procedure.use(isOwnerOrAdmin);

// Owner only (can delete things, manage billing)
const isOwner = middleware(async ({ ctx, next }) => {
  if (!ctx.userId || !ctx.tenantId) {
    throw new TRPCError({ code: "UNAUTHORIZED" });
  }
  if (ctx.userRole !== "owner") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Owner access required",
    });
  }
  return next({ ctx: { ...ctx, userId: ctx.userId, tenantId: ctx.tenantId } });
});

export const ownerOnlyProcedure = t.procedure.use(isOwner);

const isSuperAdminCheck = middleware(async ({ ctx, next }) => {
  if (!ctx.userId || !ctx.isSuperAdmin) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Super admin access required",
    });
  }
  return next({ ctx: { ...ctx, userId: ctx.userId } });
});

export const superAdminProcedure = t.procedure.use(isSuperAdminCheck);

// Permission-based procedure factory
// Usage: permissionProcedure("products.delete").mutation(...)
export const permissionProcedure = (permission: Permission) =>
  protectedProcedure.use(async (opts) => {
    const role = (opts.ctx.userRole as UserRole) || "staff";
    if (!hasPermission(role, permission)) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: `Insufficient permissions`,
      });
    }
    return opts.next({ ctx: opts.ctx });
  });
