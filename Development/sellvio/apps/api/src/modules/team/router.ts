import { z } from "zod";
import { eq, and, desc, sql } from "drizzle-orm";
import { router, protectedProcedure, permissionProcedure } from "../../lib/trpc";
import { users, teamInvites } from "@repo/db/schema";
import crypto from "crypto";
import { logActivity } from "../../lib/audit";
import { getPlanLimit } from "../../lib/plan-config";

export const teamRouter = router({
  // List team members
  list: permissionProcedure("team.view").query(async ({ ctx }) => {
    return ctx.db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        role: users.role,
        isActive: users.isActive,
        createdAt: users.createdAt,
        // The team screen reads joinedAt; without it every row showed
        // "Invalid Date" from new Date(undefined).
        joinedAt: users.createdAt,
      })
      .from(users)
      .where(eq(users.tenantId, ctx.tenantId))
      .orderBy(desc(users.createdAt));
  }),

  // Invite a team member (owner/admin only)
  invite: permissionProcedure("team.manage")
    .input(
      z.object({
        email: z.string().email(),
        role: z.enum(["admin", "manager", "staff", "packer"]),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // Check plan limit
      const tenant = await ctx.db.query.tenants.findFirst({
        where: (t, { eq: e }) => e(t.id, ctx.tenantId),
      });
      if (!tenant) throw new Error("Tenant not found");

      const limit = getPlanLimit(tenant.plan, "teamMembers");
      const [currentCount] = await ctx.db
        .select({ count: sql<number>`count(*)` })
        .from(users)
        .where(eq(users.tenantId, ctx.tenantId));

      if (Number(currentCount?.count ?? 0) >= limit) {
        throw new Error(
          `Your ${tenant.plan} plan allows up to ${limit} team members. Upgrade to add more.`
        );
      }

      // Check if user already exists in this tenant
      const existingUser = await ctx.db.query.users.findFirst({
        where: (u, { eq: e, and: a }) =>
          a(e(u.email, input.email), e(u.tenantId, ctx.tenantId)),
      });
      if (existingUser) throw new Error("This user is already a team member");

      // Check for pending invite
      const existingInvite = await ctx.db.query.teamInvites.findFirst({
        where: (inv, { eq: e, and: a }) =>
          a(
            e(inv.email, input.email),
            e(inv.tenantId, ctx.tenantId),
            e(inv.status, "pending")
          ),
      });
      if (existingInvite)
        throw new Error("An invite is already pending for this email");

      // Create invite
      const token = crypto.randomBytes(32).toString("hex");
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days

      const [invite] = await ctx.db
        .insert(teamInvites)
        .values({
          tenantId: ctx.tenantId,
          email: input.email,
          role: input.role,
          invitedBy: ctx.userId,
          token,
          expiresAt,
        })
        .returning();

      // Send invite email
      const { sendTeamInviteEmail } = await import("../../lib/email");
      const inviterUser = await ctx.db.query.users.findFirst({
        where: (u, { eq: e }) => e(u.id, ctx.userId),
      });
      sendTeamInviteEmail(
        input.email,
        inviterUser?.name || "Team Admin",
        tenant.name,
        input.role,
        token
      ).catch(() => {});

      await logActivity(ctx.tenantId, ctx.userId, "User", "team.invite_sent", "team", invite?.id, { email: input.email, role: input.role });

      return { invite, inviteUrl: `/invite/${token}` };
    }),

  // List pending invites
  pendingInvites: permissionProcedure("team.manage").query(async ({ ctx }) => {
    return ctx.db
      .select()
      .from(teamInvites)
      .where(
        and(
          eq(teamInvites.tenantId, ctx.tenantId),
          eq(teamInvites.status, "pending")
        )
      )
      .orderBy(desc(teamInvites.createdAt));
  }),

  // Cancel an invite
  cancelInvite: permissionProcedure("team.manage")
    .input(z.object({ inviteId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const [result] = await ctx.db
        .update(teamInvites)
        .set({ status: "cancelled" })
        .where(
          and(
            eq(teamInvites.id, input.inviteId),
            eq(teamInvites.tenantId, ctx.tenantId)
          )
        )
        .returning();
      return result;
    }),

  // Accept invite (called by the invited user after they sign up)
  acceptInvite: protectedProcedure
    .input(z.object({ token: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const invite = await ctx.db.query.teamInvites.findFirst({
        where: (inv, { eq: e, and: a }) =>
          a(e(inv.token, input.token), e(inv.status, "pending")),
      });

      if (!invite) throw new Error("Invalid or expired invite");
      if (new Date() > invite.expiresAt) {
        await ctx.db
          .update(teamInvites)
          .set({ status: "expired" })
          .where(eq(teamInvites.id, invite.id));
        throw new Error("This invite has expired");
      }

      // Get the current user
      const user = await ctx.db.query.users.findFirst({
        where: (u, { eq: e }) => e(u.id, ctx.userId),
      });

      if (!user) throw new Error("User not found");
      if (user.email !== invite.email)
        throw new Error("This invite was sent to a different email");

      // Update user to join the tenant
      await ctx.db
        .update(users)
        .set({
          tenantId: invite.tenantId,
          role: invite.role,
        })
        .where(eq(users.id, ctx.userId));

      // Mark invite as accepted
      await ctx.db
        .update(teamInvites)
        .set({
          status: "accepted",
          acceptedAt: new Date(),
        })
        .where(eq(teamInvites.id, invite.id));

      return { success: true, tenantId: invite.tenantId };
    }),

  // Update member role (owner/admin only, can't change owner)
  updateRole: permissionProcedure("team.manage")
    .input(
      z.object({
        userId: z.string(),
        role: z.enum(["admin", "manager", "staff", "packer"]),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // Can't change your own role
      if (input.userId === ctx.userId)
        throw new Error("Cannot change your own role");

      // Can't change the owner's role
      const target = await ctx.db.query.users.findFirst({
        where: (u, { eq: e, and: a }) =>
          a(e(u.id, input.userId), e(u.tenantId, ctx.tenantId)),
      });
      if (!target) throw new Error("User not found");
      if (target.role === "owner")
        throw new Error("Cannot change the owner's role");

      const [result] = await ctx.db
        .update(users)
        .set({ role: input.role })
        .where(
          and(eq(users.id, input.userId), eq(users.tenantId, ctx.tenantId))
        )
        .returning();
      return result;
    }),

  // Remove member (owner/admin only)
  removeMember: permissionProcedure("team.manage")
    .input(z.object({ userId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      if (input.userId === ctx.userId)
        throw new Error("Cannot remove yourself");

      const target = await ctx.db.query.users.findFirst({
        where: (u, { eq: e, and: a }) =>
          a(e(u.id, input.userId), e(u.tenantId, ctx.tenantId)),
      });
      if (!target) throw new Error("User not found");
      if (target.role === "owner") throw new Error("Cannot remove the owner");

      // Set tenantId to null (detach from tenant) rather than delete the user account
      await ctx.db
        .update(users)
        .set({ tenantId: null, role: "staff" })
        .where(eq(users.id, input.userId));

      return { success: true };
    }),
});
