/**
 * In-process scheduler for the channel sync sweep.
 *
 * The sweep used to depend entirely on an external Cloudflare Worker calling
 * /internal/auto-sync every 15 minutes. That worker stopped calling — most
 * likely its INTERNAL_CRON_SECRET was never bound, so the job returned
 * "skipped: no secret bound" and did nothing. Nothing anywhere reported it, and
 * orders quietly stopped arriving for a day and a half while every screen
 * looked healthy.
 *
 * Running the schedule inside the API removes that whole class of failure:
 * there is no second service to deploy, no secret to bind, and nothing that can
 * silently stop while the app appears fine. The HTTP endpoint stays, so an
 * external cron can still trigger a sweep — both paths share the lock below.
 */

import { runAutoSync } from "../modules/sync/auto-sync";
import { runNdrWatch } from "../modules/sync/ndr-watch";

export type SweepResult = {
  sync: Awaited<ReturnType<typeof runAutoSync>>;
  ndr: Awaited<ReturnType<typeof runNdrWatch>>;
  tookMs: number;
};

type LastSweep =
  | { at: string; ok: true; tookMs: number; channels: number; orders: number }
  | { at: string; ok: false; error: string };

let running = false;
let lastSweep: LastSweep | null = null;
let timer: ReturnType<typeof setInterval> | null = null;

/** What the last sweep did — surfaced so a stalled schedule is visible. */
export function getLastSweep(): LastSweep | null {
  return lastSweep;
}

export function isSweepRunning(): boolean {
  return running;
}

/**
 * Run one sweep, at most one at a time.
 *
 * The sweep walks every connected channel across every tenant sequentially and
 * makes a live marketplace call for each, so it gets slower as sellers are
 * added. Without this lock a run that overran its interval would have the next
 * one start on top of it — both hammering the same instance and the same
 * marketplace rate limits, each making the other slower.
 */
export async function runSweep(
  trigger: "interval" | "http"
): Promise<SweepResult | { skipped: true; reason: string }> {
  if (running) {
    console.warn(
      `[scheduler] sweep already in progress — ${trigger} trigger skipped`
    );
    return { skipped: true, reason: "a sweep is already running" };
  }

  running = true;
  const started = Date.now();

  try {
    const sync = await runAutoSync();

    // A courier account that is not connected simply yields nothing, so this is
    // safe to run for everyone. It must not be able to fail the whole sweep.
    const ndr = await runNdrWatch().catch((err) => {
      console.error("[scheduler] NDR watch failed:", err);
      return { shipmentsChecked: 0, ndrsRaised: 0, failures: 0 };
    });

    const tookMs = Date.now() - started;
    lastSweep = {
      at: new Date().toISOString(),
      ok: true,
      tookMs,
      channels: sync.channelsProcessed,
      orders: sync.ordersCreated,
    };

    console.log(
      `[scheduler] sweep via ${trigger}: ${sync.channelsProcessed} channel(s), ` +
        `${sync.ordersCreated} new order(s), ${sync.failures.length} failure(s), ${tookMs}ms`
    );

    return { sync, ndr, tookMs };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    lastSweep = { at: new Date().toISOString(), ok: false, error };
    console.error(`[scheduler] sweep via ${trigger} failed:`, error);
    throw err;
  } finally {
    running = false;
  }
}

/**
 * Start the interval.
 *
 * Off outside production unless SCHEDULER_ENABLED is set explicitly — a local
 * process pointed at the production database would otherwise start syncing real
 * sellers' channels in the background while someone is developing.
 */
export function startScheduler() {
  const explicit = process.env.SCHEDULER_ENABLED;
  const enabled =
    explicit === "true" ||
    (explicit !== "false" && process.env.NODE_ENV === "production");

  if (!enabled) {
    console.log(
      "[scheduler] not started (set SCHEDULER_ENABLED=true to run it outside production)"
    );
    return;
  }

  if (timer) return;

  const minutes = Math.max(
    5,
    Number(process.env.SYNC_INTERVAL_MINUTES) || 15
  );
  const intervalMs = minutes * 60 * 1000;

  // Deploys restart the process. Sweeping immediately would mean every deploy
  // fires a full marketplace sweep, so give the instance a moment to settle.
  const firstRunMs = 2 * 60 * 1000;

  setTimeout(() => {
    void runSweep("interval").catch(() => {});
    timer = setInterval(() => {
      void runSweep("interval").catch(() => {});
    }, intervalMs);
  }, firstRunMs);

  console.log(
    `[scheduler] channel sweep every ${minutes} min, first run in 2 min`
  );
}

export function stopScheduler() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
