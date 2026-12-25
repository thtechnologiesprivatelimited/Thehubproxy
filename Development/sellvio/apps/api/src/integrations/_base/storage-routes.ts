import { Hono } from "hono";
import crypto from "crypto";
import { auth } from "../../lib/auth";
import { getDb } from "../../lib/db";
import {
  getAdapter,
  saveConnection,
  isProviderConfigured,
} from "../../modules/storage/service";
import type { StorageProvider } from "./storage-adapter";

const storage = new Hono();

const frontendUrl = () => process.env.FRONTEND_URL || "http://localhost:3000";

/**
 * Both OAuth URLs live on the *web* origin, reached through the
 * /api/integrations proxy — never the API host directly.
 *
 * The session cookie belongs to the web app. A browser returning from Google
 * straight to the API host arrives with no cookie and gets a 401 every time,
 * unfixably. This cost us a full debugging round on the Amazon connector.
 */
const proxyPath = (provider: string, leaf: "auth" | "callback") =>
  `/api/integrations/storage/${provider}/${leaf}`;

const redirectUriFor = (provider: string) =>
  new URL(proxyPath(provider, "callback"), frontendUrl()).toString();

/** Stateless CSRF token: no server-side store, still unforgeable. */
function signState(userId: string): string {
  const secret = process.env.BETTER_AUTH_SECRET || "dev";
  const payload = `${userId}.${Date.now()}`;
  const mac = crypto
    .createHmac("sha256", secret)
    .update(payload)
    .digest("hex")
    .slice(0, 32);
  return Buffer.from(`${payload}.${mac}`).toString("base64url");
}

const STATE_TTL_MS = 15 * 60 * 1000;

function verifyState(state: string, userId: string): boolean {
  try {
    const decoded = Buffer.from(state, "base64url").toString();
    const [id, ts, mac] = decoded.split(".");
    if (!id || !ts || !mac) return false;
    if (id !== userId) return false;
    if (Date.now() - Number(ts) > STATE_TTL_MS) return false;
    const secret = process.env.BETTER_AUTH_SECRET || "dev";
    const expected = crypto
      .createHmac("sha256", secret)
      .update(`${id}.${ts}`)
      .digest("hex")
      .slice(0, 32);
    return crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expected));
  } catch {
    return false;
  }
}

function isKnownProvider(p: string): p is StorageProvider {
  return p === "google_drive" || p === "onedrive";
}

// Step 1 — send the seller to the provider's consent screen.
storage.get("/:provider/auth", async (c) => {
  const provider = c.req.param("provider");
  if (!isKnownProvider(provider)) {
    return c.json({ error: "Unknown storage provider" }, 400);
  }

  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session?.user) {
    const login = new URL("/login", frontendUrl());
    login.searchParams.set(
      "redirect",
      new URL(proxyPath(provider, "auth"), frontendUrl()).toString()
    );
    return c.redirect(login.toString());
  }

  if (!isProviderConfigured(provider)) {
    return c.redirect(
      `${frontendUrl()}/settings?error=storage_not_configured&provider=${provider}`
    );
  }

  const adapter = await getAdapter(provider);
  if (!adapter) return c.json({ error: "Unknown storage provider" }, 400);

  return c.redirect(
    adapter.getAuthUrl(redirectUriFor(provider), signState(session.user.id))
  );
});

// Step 2 — exchange the code and store the connection.
storage.get("/:provider/callback", async (c) => {
  const provider = c.req.param("provider");
  if (!isKnownProvider(provider)) {
    return c.json({ error: "Unknown storage provider" }, 400);
  }

  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session?.user) {
    return c.redirect(`${frontendUrl()}/login`);
  }

  const error = c.req.query("error");
  if (error) {
    // The seller declining is a normal outcome, not a failure to report.
    return c.redirect(
      `${frontendUrl()}/settings?storage=${error === "access_denied" ? "cancelled" : "failed"}`
    );
  }

  const code = c.req.query("code");
  const state = c.req.query("state");
  if (!code || !state || !verifyState(state, session.user.id)) {
    return c.redirect(`${frontendUrl()}/settings?storage=failed&reason=state`);
  }

  try {
    const adapter = await getAdapter(provider);
    if (!adapter) throw new Error("Unknown storage provider");

    const credentials = await adapter.exchangeCode(
      code,
      redirectUriFor(provider)
    );

    const db = getDb();
    const user = await db.query.users.findFirst({
      where: (u, { eq: e }) => e(u.id, session.user.id),
      columns: { tenantId: true },
    });
    if (!user?.tenantId) throw new Error("No tenant found");

    await saveConnection(db, user.tenantId, provider, credentials);
    return c.redirect(`${frontendUrl()}/settings?storage=connected&provider=${provider}`);
  } catch (err) {
    console.error("Storage OAuth error:", err);
    return c.redirect(`${frontendUrl()}/settings?storage=failed`);
  }
});

export { storage as storageRoutes };
