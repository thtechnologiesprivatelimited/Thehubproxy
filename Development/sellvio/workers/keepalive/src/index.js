/**
 * Sellvio scheduled worker.
 *
 * Two jobs on two schedules:
 *
 *  every 5 min  - ping the app so Render's free tier never sleeps. It suspends
 *                 after 15 minutes idle and then takes 30-60s to boot, and
 *                 GitHub Actions crons are throttled to 30-60 min gaps so they
 *                 cannot cover that window. Cloudflare crons fire on time.
 *
 *  every 15 min - pull new orders for every connected channel, so sellers do
 *                 not have to press Sync themselves. Demo channels are skipped
 *                 server-side (the mock adapter mints orders on every call).
 *
 *  daily 02:30  - two retention passes: buyer PII, and packing videos whose
 *                 marketplace claim window has closed. Both ask for a real
 *                 run; whether anything is actually removed is decided
 *                 server-side by PII_RETENTION_ENABLED and
 *                 CAPTURE_RETENTION_ENABLED. Until those are set the API
 *                 reports what it would touch and changes nothing.
 */

const KEEPALIVE_TARGETS = [
  "https://sellvio.forbedev.com/api/keep-alive",
  "https://sellvio-1.onrender.com/health",
];

const SYNC_URL = "https://sellvio-1.onrender.com/internal/auto-sync";
const RETENTION_URL =
  "https://sellvio-1.onrender.com/internal/pii-retention?dryRun=false";
const VIDEO_RETENTION_URL =
  "https://sellvio-1.onrender.com/internal/video-retention?dryRun=false";

async function pingAll() {
  const results = [];
  for (const url of KEEPALIVE_TARGETS) {
    const started = Date.now();
    try {
      const res = await fetch(url, {
        cf: { cacheTtl: 0 },
        headers: { "user-agent": "sellvio-keepalive/1.0" },
      });
      results.push(`${url} -> ${res.status} in ${Date.now() - started}ms`);
    } catch (err) {
      results.push(`${url} -> FAILED ${err}`);
    }
  }
  return results;
}

async function runAutoSync(env) {
  if (!env.INTERNAL_CRON_SECRET) return ["auto-sync skipped: no secret bound"];
  const started = Date.now();
  try {
    const res = await fetch(SYNC_URL, {
      method: "POST",
      headers: {
        "x-cron-secret": env.INTERNAL_CRON_SECRET,
        "user-agent": "sellvio-autosync/1.0",
      },
    });
    const body = await res.text();
    return [`auto-sync -> ${res.status} in ${Date.now() - started}ms :: ${body.slice(0, 200)}`];
  } catch (err) {
    return [`auto-sync -> FAILED ${err}`];
  }
}

async function callRetention(env, label, url) {
  if (!env.INTERNAL_CRON_SECRET) return [`${label} skipped: no secret bound`];
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "x-cron-secret": env.INTERNAL_CRON_SECRET,
        "user-agent": "sellvio-retention/1.0",
      },
    });
    const body = await res.text();
    return [`${label} -> ${res.status} in ${Date.now() - started}ms :: ${body.slice(0, 300)}`];
  } catch (err) {
    return [`${label} -> FAILED ${err}`];
  }
}

async function runRetention(env) {
  // Sequential, not parallel: Render's free tier is a single small instance
  // and these both walk the database.
  const pii = await callRetention(env, "pii-retention", RETENTION_URL);
  const video = await callRetention(env, "video-retention", VIDEO_RETENTION_URL);
  return [...pii, ...video];
}

export default {
  async scheduled(event, env, ctx) {
    // cron expressions are matched exactly as configured in wrangler.toml
    const isSyncTick = event.cron === "*/15 * * * *";
    const isRetentionTick = event.cron === "30 2 * * *";
    ctx.waitUntil(
      (async () => {
        await pingAll();
        if (isSyncTick) await runAutoSync(env);
        if (isRetentionTick) await runRetention(env);
      })()
    );
  },

  // Visiting the worker runs the keep-alive ping only, never the sync,
  // so a stray request cannot trigger a pull.
  async fetch() {
    const results = await pingAll();
    return new Response(results.join("\n"), {
      headers: { "content-type": "text/plain" },
    });
  },
};
