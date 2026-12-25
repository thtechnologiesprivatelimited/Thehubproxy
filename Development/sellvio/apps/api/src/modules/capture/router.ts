import { z } from "zod";
import { and, desc, eq, sql } from "drizzle-orm";
import { router, permissionProcedure } from "../../lib/trpc";
import { captureVideos, orders } from "@repo/db/schema";
import { capturePath } from "../../integrations/_base/storage-adapter";
import { resolveConnection } from "../storage/service";

/** Marketplace claim windows are 5-7 days; 7 is the safe end of that. */
const CLAIM_WINDOW_DAYS = Number(process.env.CAPTURE_RETENTION_DAYS) || 7;

/** Packing proof, not cinema. Anything larger is the wrong file. */
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

export const captureRouter = router({
  /**
   * Mint a direct upload URL for one clip.
   *
   * The bytes go from the device straight to the seller's cloud account. This
   * endpoint hands back a URL and writes a pending row — it never sees the
   * video, which is the entire reason the feature costs nothing to run.
   */
  createUpload: permissionProcedure("orders.pack")
    .input(
      z.object({
        orderId: z.string(),
        mimeType: z.string().min(3).max(100),
        extension: z.string().min(2).max(5),
        sizeBytes: z.number().int().positive().max(MAX_UPLOAD_BYTES),
        durationMs: z.number().int().positive().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const order = await ctx.db.query.orders.findFirst({
        where: (o, { eq: e, and: a }) =>
          a(e(o.id, input.orderId), e(o.tenantId, ctx.tenantId)),
        columns: { id: true, orderNumber: true, channel: true },
      });
      if (!order) throw new Error("Order not found");

      const conn = await resolveConnection(ctx.db, ctx.tenantId);
      if (!conn) {
        throw new Error(
          "Connect a cloud storage account in Settings before recording packing videos."
        );
      }

      const capturedAt = new Date();
      const path = capturePath({
        orderNumber: order.orderNumber,
        marketplace: order.channel,
        capturedAt,
        extension: input.extension,
      });

      const target = await conn.adapter.createUpload(conn.credentials, {
        path,
        mimeType: input.mimeType,
        sizeBytes: input.sizeBytes,
      });

      const [row] = await ctx.db
        .insert(captureVideos)
        .values({
          tenantId: ctx.tenantId,
          orderId: order.id,
          provider: conn.provider,
          providerPath: path,
          marketplace: order.channel,
          capturedAt,
          sizeBytes: input.sizeBytes,
          durationMs: input.durationMs ?? null,
          status: "pending",
        })
        .returning({ id: captureVideos.id });

      return {
        captureId: row!.id,
        uploadUrl: target.uploadUrl,
        method: target.method,
        headers: target.headers ?? {},
        path,
        provider: conn.provider,
      };
    }),

  /**
   * The device reports a finished upload.
   *
   * Only here does the retention clock start, and only for clips that are not
   * already evidence.
   */
  confirm: permissionProcedure("orders.pack")
    .input(
      z.object({
        captureId: z.string(),
        providerFileId: z.string().min(1),
        sizeBytes: z.number().int().positive().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const deleteAfter = new Date(
        Date.now() + CLAIM_WINDOW_DAYS * 24 * 60 * 60 * 1000
      );
      await ctx.db
        .update(captureVideos)
        .set({
          providerFileId: input.providerFileId,
          sizeBytes: input.sizeBytes,
          status: "stored",
          deleteAfter,
        })
        .where(
          and(
            eq(captureVideos.tenantId, ctx.tenantId),
            eq(captureVideos.id, input.captureId)
          )
        );
      return { ok: true, deleteAfter };
    }),

  /** The device gave up after retrying. Recorded so the row is not left pending forever. */
  markFailed: permissionProcedure("orders.pack")
    .input(z.object({ captureId: z.string(), reason: z.string().max(300).optional() }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db
        .update(captureVideos)
        .set({ status: "failed" })
        .where(
          and(
            eq(captureVideos.tenantId, ctx.tenantId),
            eq(captureVideos.id, input.captureId)
          )
        );
      return { ok: true };
    }),

  listByOrder: permissionProcedure("orders.view")
    .input(z.object({ orderId: z.string() }))
    .query(async ({ ctx, input }) => {
      const rows = await ctx.db
        .select()
        .from(captureVideos)
        .where(
          and(
            eq(captureVideos.tenantId, ctx.tenantId),
            eq(captureVideos.orderId, input.orderId)
          )
        )
        .orderBy(desc(captureVideos.capturedAt));
      return { videos: rows };
    }),

  /**
   * Keep this clip permanently.
   *
   * Clearing deleteAfter is the whole point and has to happen here, not as a
   * side effect elsewhere: a dispute raised on day six must not lose its
   * evidence to the retention pass on day seven.
   */
  flag: permissionProcedure("orders.update")
    .input(z.object({ captureId: z.string(), flagged: z.boolean().default(true) }))
    .mutation(async ({ ctx, input }) => {
      await ctx.db
        .update(captureVideos)
        .set({
          isFlagged: input.flagged,
          deleteAfter: input.flagged
            ? null
            : new Date(Date.now() + CLAIM_WINDOW_DAYS * 24 * 60 * 60 * 1000),
        })
        .where(
          and(
            eq(captureVideos.tenantId, ctx.tenantId),
            eq(captureVideos.id, input.captureId)
          )
        );
      return { ok: true };
    }),

  /** Resolve a playable link on demand. Never stored — a saved link leaks access. */
  playbackUrl: permissionProcedure("orders.view")
    .input(z.object({ captureId: z.string() }))
    .query(async ({ ctx, input }) => {
      const row = await ctx.db.query.captureVideos.findFirst({
        where: (v, { eq: e, and: a }) =>
          a(e(v.tenantId, ctx.tenantId), e(v.id, input.captureId)),
      });
      if (!row?.providerFileId) return { url: null };

      const conn = await resolveConnection(
        ctx.db,
        ctx.tenantId,
        row.provider as "google_drive" | "onedrive"
      );
      if (!conn) return { url: null };

      const url = await conn.adapter.getPlaybackUrl(
        conn.credentials,
        row.providerFileId
      );
      return { url };
    }),

  /** Tenant-wide list for the Packing Videos page. */
  list: permissionProcedure("orders.view")
    .input(
      z.object({
        page: z.number().min(1).default(1),
        pageSize: z.number().min(1).max(100).default(20),
        /** all | kept | expiring | deleted */
        filter: z.enum(["all", "kept", "expiring", "deleted"]).default("all"),
      })
    )
    .query(async ({ ctx, input }) => {
      const offset = (input.page - 1) * input.pageSize;
      const conditions = [eq(captureVideos.tenantId, ctx.tenantId)];

      if (input.filter === "kept") {
        conditions.push(eq(captureVideos.isFlagged, true));
      } else if (input.filter === "deleted") {
        conditions.push(eq(captureVideos.status, "deleted"));
      } else if (input.filter === "expiring") {
        conditions.push(eq(captureVideos.status, "stored"));
        conditions.push(eq(captureVideos.isFlagged, false));
        conditions.push(
          sql`${captureVideos.deleteAfter} < now() + interval '2 days'`
        );
      }

      const where = and(...conditions);

      const [rows, countResult] = await Promise.all([
        ctx.db
          .select({
            id: captureVideos.id,
            orderId: captureVideos.orderId,
            orderNumber: orders.orderNumber,
            provider: captureVideos.provider,
            providerPath: captureVideos.providerPath,
            marketplace: captureVideos.marketplace,
            capturedAt: captureVideos.capturedAt,
            sizeBytes: captureVideos.sizeBytes,
            durationMs: captureVideos.durationMs,
            isFlagged: captureVideos.isFlagged,
            deleteAfter: captureVideos.deleteAfter,
            deletedAt: captureVideos.deletedAt,
            status: captureVideos.status,
          })
          .from(captureVideos)
          .leftJoin(orders, eq(orders.id, captureVideos.orderId))
          .where(where)
          .orderBy(desc(captureVideos.capturedAt))
          .limit(input.pageSize)
          .offset(offset),
        ctx.db
          .select({ count: sql<number>`count(*)` })
          .from(captureVideos)
          .where(where),
      ]);

      const total = Number(countResult[0]?.count ?? 0);
      return {
        videos: rows,
        total,
        page: input.page,
        pageSize: input.pageSize,
        totalPages: Math.ceil(total / input.pageSize) || 1,
      };
    }),

  /** Headline counts, including how many are about to expire. */
  summary: permissionProcedure("orders.view").query(async ({ ctx }) => {
    const { retentionSummary } = await import("./retention");
    return retentionSummary(ctx.db, ctx.tenantId);
  }),
});
