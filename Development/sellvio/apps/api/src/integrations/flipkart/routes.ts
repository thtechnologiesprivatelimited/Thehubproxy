import { Hono } from "hono";
import crypto from "crypto";
import { flipkartAdapter } from "./adapter";
import { getDb } from "../../lib/db";
import { channels } from "@repo/db/schema";
import { eq } from "drizzle-orm";
import { auth } from "../../lib/auth";
import { encryptCredentials } from "../../lib/encryption";

const flipkart = new Hono();

// Connect with API credentials (POST from frontend form)
flipkart.post("/connect", async (c) => {
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session?.user) return c.json({ error: "Unauthorized" }, 401);

  const body = (await c.req.json()) as {
    applicationId: string;
    applicationSecret: string;
  };

  if (!body.applicationId || !body.applicationSecret) {
    return c.json({ error: "Missing credentials" }, 400);
  }

  try {
    // Verify credentials by getting a token
    const { accessToken } = await flipkartAdapter.exchangeToken(
      body.applicationId,
      body.applicationSecret
    );

    const db = getDb();
    const user = await db.query.users.findFirst({
      where: (users, { eq: e }) => e(users.id, session.user.id),
      columns: { tenantId: true },
    });

    if (!user?.tenantId)
      return c.json({ error: "No tenant found" }, 400);

    // Identify which Flipkart account this is, so a seller can connect more
    // than one. Where Flipkart will not tell us, mint an identifier instead of
    // matching on type alone — a wrong match overwrites a working connection
    // and takes its orders offline silently.
    const sellerId =
      (await flipkartAdapter.getSellerId(accessToken)) ??
      `fk-${crypto.randomBytes(6).toString("hex")}`;

    const existing = await db.query.channels.findFirst({
      where: (ch, { eq: e, and: a }) =>
        a(
          e(ch.tenantId, user.tenantId!),
          e(ch.type, "flipkart"),
          e(ch.externalAccountId, sellerId)
        ),
    });

    if (existing) {
      await db
        .update(channels)
        .set({
          name: "Flipkart",
          credentials: encryptCredentials({
            applicationId: body.applicationId,
            applicationSecret: body.applicationSecret,
            accessToken,
          }),
          isActive: true,
          status: "connected",
          lastSyncAt: new Date(),
        })
        .where(eq(channels.id, existing.id));
    } else {
      await db.insert(channels).values({
        tenantId: user.tenantId,
        type: "flipkart",
        name: `Flipkart · ${sellerId}`,
        externalAccountId: sellerId,
        credentials: encryptCredentials({
          applicationId: body.applicationId,
          applicationSecret: body.applicationSecret,
          accessToken,
        }),
        isActive: true,
        status: "connected",
        lastSyncAt: new Date(),
      });
    }

    return c.json({ success: true });
  } catch (error) {
    return c.json({ error: "Invalid Flipkart credentials" }, 400);
  }
});


const frontendUrl = () => process.env.FRONTEND_URL || "http://localhost:3000";

/**
 * Both URLs sit on the web origin and reach the API through the
 * /api/integrations proxy. The session cookie belongs to the web app, so a
 * seller returning from Flipkart straight to the API host arrives with no
 * cookie and gets a 401 — the same trap the Amazon connector fell into.
 */
const PROXY_AUTH = "/api/integrations/flipkart/auth";
const PROXY_CALLBACK = "/api/integrations/flipkart/callback";
const redirectUri = () => new URL(PROXY_CALLBACK, frontendUrl()).toString();

/** Stateless CSRF token, same shape as the storage connectors. */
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
    const [id, ts, mac] = Buffer.from(state, "base64url").toString().split(".");
    if (!id || !ts || !mac || id !== userId) return false;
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

// Step 1 — send the seller to Flipkart to approve Sellvio.
flipkart.get("/auth", async (c) => {
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session?.user) {
    const login = new URL("/login", frontendUrl());
    login.searchParams.set("redirect", new URL(PROXY_AUTH, frontendUrl()).toString());
    return c.redirect(login.toString());
  }

  if (!process.env.FLIPKART_PARTNER_CLIENT_ID) {
    return c.redirect(`${frontendUrl()}/channels?error=flipkart_not_configured`);
  }

  return c.redirect(
    flipkartAdapter.getSellerAuthUrl(redirectUri(), signState(session.user.id))
  );
});

// Step 2 — exchange the code and store the seller's tokens.
flipkart.get("/callback", async (c) => {
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session?.user) return c.redirect(`${frontendUrl()}/login`);

  const error = c.req.query("error");
  if (error) {
    // A seller declining is a normal outcome, not a failure to report.
    return c.redirect(
      `${frontendUrl()}/channels?flipkart=${error === "access_denied" ? "cancelled" : "failed"}`
    );
  }

  const code = c.req.query("code");
  const state = c.req.query("state");
  if (!code || !state || !verifyState(state, session.user.id)) {
    return c.redirect(`${frontendUrl()}/channels?flipkart=failed&reason=state`);
  }

  try {
    const tokens = await flipkartAdapter.exchangeAuthCode(
      code,
      redirectUri(),
      state
    );

    const db = getDb();
    const user = await db.query.users.findFirst({
      where: (users, { eq: e }) => e(users.id, session.user.id),
      columns: { tenantId: true },
    });
    if (!user?.tenantId) throw new Error("No tenant found");

    // Identify which Flipkart account this is, so a seller can connect more
    // than one. Where Flipkart will not tell us, mint an identifier instead of
    // matching on type alone — a wrong match overwrites a working connection
    // and takes its orders offline silently.
    const sellerId =
      (await flipkartAdapter.getSellerId(tokens.accessToken)) ??
      `fk-${crypto.randomBytes(6).toString("hex")}`;

    const existing = await db.query.channels.findFirst({
      where: (ch, { eq: e, and: a }) =>
        a(
          e(ch.tenantId, user.tenantId!),
          e(ch.type, "flipkart"),
          e(ch.externalAccountId, sellerId)
        ),
    });

    // authMode marks how this channel was connected. The sync path needs to
    // know: a seller-authorised channel refreshes with its own refresh token,
    // a self-access one re-issues from client credentials.
    const credentials = encryptCredentials({
      authMode: "seller_oauth",
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt: String(tokens.expiresAt),
      ...(tokens.refreshExpiresAt
        ? { refreshExpiresAt: String(tokens.refreshExpiresAt) }
        : {}),
    });

    if (existing) {
      await db
        .update(channels)
        .set({
          credentials,
          externalAccountId: sellerId,
          status: "connected",
          isActive: true,
          lastError: null,
        })
        .where(eq(channels.id, existing.id));
    } else {
      await db.insert(channels).values({
        tenantId: user.tenantId,
        type: "flipkart",
        name: `Flipkart · ${sellerId}`,
        externalAccountId: sellerId,
        credentials,
        status: "connected",
        isActive: true,
      });
    }

    return c.redirect(`${frontendUrl()}/channels?flipkart=connected`);
  } catch (err) {
    console.error("Flipkart OAuth error:", err);
    return c.redirect(`${frontendUrl()}/channels?flipkart=failed`);
  }
});

export { flipkart as flipkartRoutes };