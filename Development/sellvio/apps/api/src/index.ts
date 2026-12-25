import { config } from "dotenv";
// Load .env from monorepo root in development; Railway/production sets env vars directly
config({ path: "../../.env" });
config(); // Also check local .env

import { initSentry, captureError } from "./lib/sentry";
initSentry();

import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger as honoLogger } from "hono/logger";
import { trpcServer } from "@hono/trpc-server";
import { appRouter } from "./router";
import { createContext } from "./lib/trpc";
import { storageRoutes } from "./integrations/_base/storage-routes";
import { genericWebhookRoutes } from "./integrations/_base/webhook-routes";
import { auth } from "./lib/auth";
import { getDb } from "./lib/db";
import { logger, correlationIdMiddleware } from "./lib/logger";
import { serve } from "@hono/node-server";
import { serve as serveInngest } from "inngest/hono";
import { inngest } from "./lib/inngest";
import { jobs } from "./jobs";
import { rateLimiter } from "./middleware/rate-limit";
import { requestId } from "./middleware/request-id";
import { shopifyRoutes } from "./integrations/shopify/routes";
import { shopifyWebhookRoutes } from "./integrations/shopify/webhooks";
import { amazonRoutes } from "./integrations/amazon/routes";
import { flipkartRoutes } from "./integrations/flipkart/routes";
import { meeshoRoutes } from "./integrations/meesho/routes";
import { razorpayWebhookRoutes } from "./integrations/razorpay/webhooks";
import { ondcRoutes } from "./integrations/ondc/endpoints";
import { tallyRoutes } from "./integrations/tally/routes";
import { wooCommerceRoutes } from "./integrations/woocommerce/routes";
import { publicTrackRoutes } from "./modules/public/track";

// Validate required env vars at startup
const isProduction = process.env.NODE_ENV === "production";
if (!process.env.ENCRYPTION_KEY) {
  if (isProduction) {
    throw new Error("FATAL: ENCRYPTION_KEY must be set in production. Channel credentials would be stored in plaintext.");
  }
  console.warn("WARNING: ENCRYPTION_KEY not set. Channel credentials will not be encrypted.");
}
if (isProduction && !process.env.ALLOWED_ORIGINS) {
  throw new Error("FATAL: ALLOWED_ORIGINS must be set in production.");
}
if (isProduction && !process.env.DATABASE_URL) {
  throw new Error("FATAL: DATABASE_URL must be set in production.");
}

import type { ScopedLogger } from "./lib/logger";

const app = new Hono<{ Variables: { requestId: string; correlationId: string; log: ScopedLogger } }>();

// Global error handler — prevent stack trace leaks
app.onError((err, c) => {
  logger.error("Unhandled error", {
    requestId: c.get("requestId"),
    error: err.message,
    ...(isProduction ? {} : { stack: err.stack }),
  });
  captureError(err, { requestId: c.get("requestId"), path: c.req.path });
  return c.json({
    error: "Internal server error",
    ...(isProduction ? {} : { message: err.message }),
  }, 500);
});

// Middleware
app.use("*", requestId());
app.use("*", correlationIdMiddleware());
app.use("*", honoLogger());
app.use("*", rateLimiter({ name: "general", limit: 200 }));
app.use(
  "*",
  cors({
    origin: (process.env.ALLOWED_ORIGINS || "http://localhost:3000").split(",").map(o => o.trim()).filter(Boolean),
    credentials: true,
  })
);

// Health check
app.get("/", (c) => {
  return c.json({
    name: "Sellvio API",
    version: "0.1.0",
    status: "ok",
  });
});

app.get("/health", (c) => {
  return c.json({ status: "ok", timestamp: new Date().toISOString() });
});

// Auth rate limit (60/min — higher because proxy shares IP)
app.use("/api/auth/*", rateLimiter({ name: "auth", limit: 60, windowMs: 60_000 }));

// Better Auth — handles /api/auth/* routes (signup, signin, session, etc.)
app.on(["POST", "GET"], "/api/auth/**", (c) => {
  return auth.handler(c.req.raw);
});

// Scheduled sync, called by the Cloudflare cron worker. Guarded by a shared
// secret rather than a session, since there is no user behind it.
app.post("/internal/auto-sync", async (c) => {
  const secret = process.env.INTERNAL_CRON_SECRET;
  if (!secret) return c.json({ error: "Auto sync not configured" }, 503);
  if (c.req.header("x-cron-secret") !== secret) {
    return c.json({ error: "Forbidden" }, 403);
  }
  // Shares the in-process lock, so an external cron and the internal interval
  // can never sweep at the same time.
  const { runSweep, getLastSweep } = await import("./lib/scheduler");
  const result = await runSweep("http");
  if ("skipped" in result) {
    return c.json({ skipped: true, reason: result.reason, last: getLastSweep() }, 409);
  }
  return c.json({ ...result, last: getLastSweep() });
});

// Buyer PII retention purge, required by marketplace data protection policies.
// Deliberately hard to fire by accident: it reports only, unless the deployment
// opts in with PII_RETENTION_ENABLED *and* the caller asks for dryRun=false.
app.post("/internal/pii-retention", async (c) => {
  const secret = process.env.INTERNAL_CRON_SECRET;
  if (!secret) return c.json({ error: "Retention not configured" }, 503);
  if (c.req.header("x-cron-secret") !== secret) {
    return c.json({ error: "Forbidden" }, 403);
  }

  const { runPiiRetention, retentionConfig } = await import(
    "./modules/privacy/retention"
  );
  const { enabled } = retentionConfig();
  const asked = c.req.query("dryRun") === "false";
  const dryRun = !asked || !enabled;

  const started = Date.now();
  const result = await runPiiRetention({ dryRun });
  return c.json({
    ...result,
    enabled,
    // Say why nothing was deleted, so a dry run is never mistaken for a live one
    note: result.dryRun
      ? enabled
        ? "Dry run. Pass ?dryRun=false to redact."
        : "Reporting only. Set PII_RETENTION_ENABLED=true to allow redaction."
      : undefined,
    tookMs: Date.now() - started,
  });
});

// Packing-video retention. Same two-lock shape as the PII purge: the
// deployment must opt in AND the caller must ask for a real run, so a stray
// request can only ever produce a report.
app.post("/internal/video-retention", async (c) => {
  const secret = process.env.INTERNAL_CRON_SECRET;
  if (!secret) return c.json({ error: "Retention not configured" }, 503);
  if (c.req.header("x-cron-secret") !== secret) {
    return c.json({ error: "Forbidden" }, 403);
  }

  const { runVideoRetention, videoRetentionEnabled } = await import(
    "./modules/capture/retention"
  );
  const enabled = videoRetentionEnabled();
  const asked = c.req.query("dryRun") === "false";
  const dryRun = !asked || !enabled;

  const started = Date.now();
  const result = await runVideoRetention({ dryRun });
  return c.json({
    ...result,
    enabled,
    note: result.dryRun
      ? enabled
        ? "Dry run. Pass ?dryRun=false to delete."
        : "Reporting only. Set CAPTURE_RETENTION_ENABLED=true to allow deletion."
      : undefined,
    tookMs: Date.now() - started,
  });
});

// Public customer-facing tracking page API (no auth, tighter rate limit)
app.use("/public/*", rateLimiter({ name: "public", limit: 60, windowMs: 60_000 }));
app.route("/public", publicTrackRoutes);

// Shopify integration routes
app.route("/integrations/shopify", shopifyRoutes);
// One endpoint for every push-based marketplace, identified by a per-channel
// token in the URL rather than anything in the body.
app.route("/webhooks", genericWebhookRoutes);

app.route("/webhooks/shopify", shopifyWebhookRoutes);

// Amazon integration routes
app.route("/integrations/amazon", amazonRoutes);

// Seller-owned cloud storage (Google Drive, OneDrive)
app.route("/integrations/storage", storageRoutes);

// Flipkart integration routes
app.route("/integrations/flipkart", flipkartRoutes);

// Meesho integration routes
app.route("/integrations/meesho", meeshoRoutes);

// Razorpay webhook routes
app.route("/webhooks/razorpay", razorpayWebhookRoutes);

// ONDC auto-connect (uses platform credentials, not seller's)
app.post("/integrations/ondc/connect", async (c) => {
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session?.user) return c.json({ error: "Unauthorized" }, 401);

  const db = getDb();
  const user = await db.query.users.findFirst({
    where: (u, { eq: e }) => e(u.id, session.user.id),
    columns: { tenantId: true },
  });
  if (!user?.tenantId) return c.json({ error: "No tenant" }, 400);

  const { eq } = await import("drizzle-orm");
  const { channels } = await import("@repo/db/schema");

  const existing = await db.query.channels.findFirst({
    where: (ch, { eq: e, and: a }) => a(e(ch.tenantId, user.tenantId!), e(ch.type, "ondc")),
  });

  if (existing) {
    await db.update(channels).set({ isActive: true, status: "connected", lastSyncAt: new Date() })
      .where(eq(channels.id, existing.id));
  } else {
    await db.insert(channels).values({
      tenantId: user.tenantId,
      type: "ondc",
      name: "ONDC",
      isActive: true,
      status: "connected",
      credentials: {},
      lastSyncAt: new Date(),
    });
  }

  return c.json({ success: true });
});

// Shiprocket per-seller connect
app.post("/integrations/shiprocket/connect", async (c) => {
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session?.user) return c.json({ error: "Unauthorized" }, 401);

  const { email, password } = await c.req.json();
  if (!email || !password) return c.json({ error: "Email and password required" }, 400);

  // Verify credentials by trying to authenticate
  try {
    const res = await fetch("https://apiv2.shiprocket.in/v1/external/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    if (!res.ok) throw new Error("Invalid credentials");
    const data = (await res.json()) as { token?: string };
    if (!data.token) throw new Error("No token received");
  } catch {
    return c.json({ error: "Invalid Shiprocket credentials. Check email and password." }, 400);
  }

  const db = getDb();
  const user = await db.query.users.findFirst({
    where: (u, { eq: e }) => e(u.id, session.user.id),
    columns: { tenantId: true },
  });
  if (!user?.tenantId) return c.json({ error: "No tenant" }, 400);

  const { eq } = await import("drizzle-orm");
  const { channels } = await import("@repo/db/schema");
  const { encryptCredentials } = await import("./lib/encryption");

  const existing = await db.query.channels.findFirst({
    where: (ch, { eq: e, and: a }) => a(e(ch.tenantId, user.tenantId!), e(ch.type, "shiprocket")),
  });

  const credentials = encryptCredentials({ email, password });

  if (existing) {
    await db.update(channels).set({ credentials, isActive: true, status: "connected", lastSyncAt: new Date() })
      .where(eq(channels.id, existing.id));
  } else {
    await db.insert(channels).values({
      tenantId: user.tenantId,
      type: "shiprocket",
      name: "Shiprocket",
      isActive: true,
      status: "connected",
      credentials,
      lastSyncAt: new Date(),
    });
  }

  return c.json({ success: true });
});

// ONDC Beckn protocol endpoints (BPP — seller side)
app.route("/ondc", ondcRoutes);

// Tally ERP integration (XML export for accounting)
app.route("/integrations/tally", tallyRoutes);

// WooCommerce integration routes
app.route("/integrations/woocommerce", wooCommerceRoutes);

// Inngest background jobs endpoint
app.on(["GET", "PUT", "POST"], "/api/inngest", serveInngest({ client: inngest, functions: jobs }));

// API v1 sub-app
const v1 = new Hono();
v1.use(
  "/trpc/*",
  trpcServer({
    router: appRouter,
    createContext: (_opts, c) => createContext(c),
  })
);
app.route("/api/v1", v1);

// Legacy /trpc/* route — backward compatible, deprecated
app.use("/trpc/*", async (c, next) => {
  c.header("X-API-Deprecated", "Use /api/v1/trpc/* instead");
  await next();
});
app.use(
  "/trpc/*",
  trpcServer({
    router: appRouter,
    createContext: (_opts, c) => createContext(c),
  })
);

// Start server in dev mode
const port = Number(process.env.PORT) || 8787;
console.log(`Sellvio API running on http://localhost:${port}`);

serve({
  fetch: app.fetch,
  port,
});

// The sweep no longer depends on an external cron reaching us. See
// lib/scheduler.ts — the previous arrangement stopped silently and orders
// stopped arriving for a day and a half with nothing reporting it.
void import("./lib/scheduler").then(({ startScheduler }) => startScheduler());

export default app;
export type { AppRouter } from "./router";
