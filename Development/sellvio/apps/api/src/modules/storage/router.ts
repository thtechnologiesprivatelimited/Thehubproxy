import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { router, permissionProcedure } from "../../lib/trpc";
import { storageConnections } from "@repo/db/schema";
import { PROVIDERS, isProviderConfigured, getAdapter } from "./service";

const providerEnum = z.enum(["google_drive", "onedrive"]);

export const storageRouter = router({
  /**
   * Connected accounts plus which providers this deployment can offer at all.
   *
   * A provider with no OAuth app registered is reported as unavailable rather
   * than shown as a button that fails after two redirects.
   */
  list: permissionProcedure("settings.view").query(async ({ ctx }) => {
    const rows = await ctx.db
      .select({
        id: storageConnections.id,
        provider: storageConnections.provider,
        accountEmail: storageConnections.accountEmail,
        isDefault: storageConnections.isDefault,
        status: storageConnections.status,
        lastError: storageConnections.lastError,
        connectedAt: storageConnections.connectedAt,
      })
      .from(storageConnections)
      .where(eq(storageConnections.tenantId, ctx.tenantId));

    const available = await Promise.all(
      PROVIDERS.map(async (provider) => {
        const adapter = await getAdapter(provider);
        return {
          provider,
          displayName: adapter?.displayName ?? provider,
          configured: isProviderConfigured(provider),
          scopes: adapter?.scopes ?? [],
        };
      })
    );

    return { connections: rows, available };
  }),

  /** Choose which account new clips go to when several are connected. */
  setDefault: permissionProcedure("settings.manage")
    .input(z.object({ provider: providerEnum }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db
        .update(storageConnections)
        .set({ isDefault: false, updatedAt: new Date() })
        .where(eq(storageConnections.tenantId, ctx.tenantId));

      await ctx.db
        .update(storageConnections)
        .set({ isDefault: true, updatedAt: new Date() })
        .where(
          and(
            eq(storageConnections.tenantId, ctx.tenantId),
            eq(storageConnections.provider, input.provider)
          )
        );
      return { ok: true };
    }),

  /**
   * Forget the connection.
   *
   * Only the token is dropped. Clips already in the seller's Drive stay
   * exactly where they are — they are the seller's files, in the seller's
   * account, and deleting someone's evidence because they disconnected an
   * integration would be indefensible.
   */
  disconnect: permissionProcedure("settings.manage")
    .input(z.object({ provider: providerEnum }))
    .mutation(async ({ ctx, input }) => {
      const [removed] = await ctx.db
        .delete(storageConnections)
        .where(
          and(
            eq(storageConnections.tenantId, ctx.tenantId),
            eq(storageConnections.provider, input.provider)
          )
        )
        .returning({ wasDefault: storageConnections.isDefault });

      // Promote another connection so uploads keep working.
      if (removed?.wasDefault) {
        const [next] = await ctx.db
          .select({ id: storageConnections.id })
          .from(storageConnections)
          .where(eq(storageConnections.tenantId, ctx.tenantId))
          .limit(1);
        if (next) {
          await ctx.db
            .update(storageConnections)
            .set({ isDefault: true })
            .where(eq(storageConnections.id, next.id));
        }
      }

      return { ok: true };
    }),

  /** Prove a connection still works, without waiting for an upload to fail. */
  test: permissionProcedure("settings.view")
    .input(z.object({ provider: providerEnum.optional() }))
    .mutation(async ({ ctx, input }) => {
      const { resolveConnection } = await import("./service");
      const conn = await resolveConnection(ctx.db, ctx.tenantId, input.provider);
      if (!conn) {
        return { ok: false, message: "No working storage connection." };
      }
      const email = await conn.adapter.getAccountEmail(
        conn.credentials.accessToken ?? ""
      );
      return {
        ok: Boolean(email),
        provider: conn.provider,
        accountEmail: email,
        message: email ? `Connected as ${email}` : "Token no longer valid.",
      };
    }),
});
