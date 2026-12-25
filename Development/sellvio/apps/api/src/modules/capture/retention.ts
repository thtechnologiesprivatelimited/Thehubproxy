import { and, eq, isNull, lt, sql } from "drizzle-orm";
import { getDb } from "../../lib/db";
import { captureVideos } from "@repo/db/schema";
import { resolveConnection } from "../storage/service";

/**
 * Delete packing videos whose marketplace claim window has closed.
 *
 * Without this, every order a seller ever ships accumulates in their Drive
 * forever. With it, only the clips that turned into disputes survive — which
 * is the only reason a seller would agree to record them in the first place.
 *
 * Flagged clips are never touched. `capture.flag` clears `delete_after`, so a
 * dispute raised inside the window takes the clip out of reach of this pass
 * before it can run.
 *
 * Disabled unless CAPTURE_RETENTION_ENABLED is set. Run with dryRun first.
 */

export type VideoRetentionResult = {
  dryRun: boolean;
  /** Past their window, unflagged, still present at the provider. */
  eligible: number;
  deleted: number;
  /** Rows whose seller has since disconnected storage — cannot be deleted. */
  unreachable: number;
  /** Uploads that never completed, tidied up. */
  stalePending: number;
  failures: number;
  sample: Array<{ path: string; provider: string; deleteAfter: string }>;
};

export function videoRetentionEnabled(): boolean {
  return process.env.CAPTURE_RETENTION_ENABLED === "true";
}

/** An upload that never confirmed within this long is not coming back. */
const STALE_PENDING_HOURS = 48;

export async function runVideoRetention(
  opts: { dryRun?: boolean } = {}
): Promise<VideoRetentionResult> {
  const dryRun = opts.dryRun !== false;
  const db = getDb();
  const now = new Date();

  const result: VideoRetentionResult = {
    dryRun,
    eligible: 0,
    deleted: 0,
    unreachable: 0,
    stalePending: 0,
    failures: 0,
    sample: [],
  };

  const due = await db
    .select()
    .from(captureVideos)
    .where(
      and(
        eq(captureVideos.isFlagged, false),
        isNull(captureVideos.deletedAt),
        eq(captureVideos.status, "stored"),
        lt(captureVideos.deleteAfter, now),
        // Never expire a clip for an order that came back. A packing video is
        // the single strongest piece of evidence in a return dispute, and the
        // seller should not have to remember to press Keep within the claim
        // window to hold on to it.
        sql`NOT EXISTS (
          SELECT 1 FROM orders o
          WHERE o.id = ${captureVideos.orderId}
            AND (
              o.status IN ('returned', 'rto')
              OR EXISTS (SELECT 1 FROM returns r WHERE r.order_id = o.id)
              OR EXISTS (SELECT 1 FROM ndr_records n WHERE n.order_id = o.id)
              OR EXISTS (
                SELECT 1 FROM payments p
                WHERE p.order_id = o.id AND p.status = 'discrepancy'
              )
            )
        )`
      )
    )
    .limit(500);

  result.eligible = due.length;
  result.sample = due.slice(0, 5).map((v) => ({
    path: v.providerPath,
    provider: v.provider,
    deleteAfter: v.deleteAfter?.toISOString() ?? "",
  }));

  // Uploads abandoned mid-flight hold no provider file, so there is nothing to
  // delete remotely — they just should not sit as "pending" forever.
  const staleCutoff = new Date(Date.now() - STALE_PENDING_HOURS * 3600_000);
  const stale = await db
    .select({ id: captureVideos.id })
    .from(captureVideos)
    .where(
      and(
        eq(captureVideos.status, "pending"),
        lt(captureVideos.capturedAt, staleCutoff)
      )
    );
  result.stalePending = stale.length;

  if (dryRun) return result;

  // One connection per tenant, not per video: a seller with 200 expiring clips
  // should not trigger 200 token refreshes.
  const connections = new Map<
    string,
    Awaited<ReturnType<typeof resolveConnection>>
  >();

  for (const video of due) {
    try {
      const key = `${video.tenantId}:${video.provider}`;
      if (!connections.has(key)) {
        connections.set(
          key,
          await resolveConnection(
            db,
            video.tenantId,
            video.provider as "google_drive" | "onedrive"
          )
        );
      }
      const conn = connections.get(key);

      if (!conn) {
        // Storage disconnected or the token was revoked. Leave the row alone
        // so it is retried once the seller reconnects, rather than marking a
        // file deleted that is still sitting in their Drive.
        result.unreachable++;
        continue;
      }

      const ok = video.providerFileId
        ? await conn.adapter.deleteFile(conn.credentials, video.providerFileId)
        : true;

      if (!ok) {
        result.failures++;
        continue;
      }

      await db
        .update(captureVideos)
        .set({ status: "deleted", deletedAt: new Date() })
        .where(eq(captureVideos.id, video.id));
      result.deleted++;
    } catch {
      result.failures++;
    }
  }

  if (stale.length > 0) {
    await db
      .update(captureVideos)
      .set({ status: "failed" })
      .where(
        and(
          eq(captureVideos.status, "pending"),
          lt(captureVideos.capturedAt, staleCutoff)
        )
      );
  }

  return result;
}

/** Counts for the dashboard: what is kept, what is about to go. */
export async function retentionSummary(db: ReturnType<typeof getDb>, tenantId: string) {
  const [row] = await db
    .select({
      stored: sql<number>`count(*) filter (where ${captureVideos.status} = 'stored')`,
      flagged: sql<number>`count(*) filter (where ${captureVideos.isFlagged} = true)`,
      expiringSoon: sql<number>`count(*) filter (where ${captureVideos.status} = 'stored' and ${captureVideos.isFlagged} = false and ${captureVideos.deleteAfter} < now() + interval '2 days')`,
      deleted: sql<number>`count(*) filter (where ${captureVideos.status} = 'deleted')`,
    })
    .from(captureVideos)
    .where(eq(captureVideos.tenantId, tenantId));

  return {
    stored: Number(row?.stored ?? 0),
    flagged: Number(row?.flagged ?? 0),
    expiringSoon: Number(row?.expiringSoon ?? 0),
    deleted: Number(row?.deleted ?? 0),
  };
}
