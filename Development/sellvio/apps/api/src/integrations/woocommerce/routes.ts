import { Hono } from "hono";
import { getDb } from "../../lib/db";
import { channels } from "@repo/db/schema";
import { eq } from "drizzle-orm";
import { encryptCredentials } from "../../lib/encryption";
import { auth } from "../../lib/auth";

const woo = new Hono();

/**
 * Connect a WooCommerce store.
 * WooCommerce uses REST API keys (consumer key + secret), not OAuth.
 * The seller generates these from WP Admin > WooCommerce > Settings > Advanced > REST API.
 */
woo.post("/connect", async (c) => {
  // The tenant comes from the session, never from the body: taking it from the
  // request let anyone attach a store to someone else's account.
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session?.user) return c.json({ error: "Unauthorized" }, 401);

  const { shopUrl, consumerKey, consumerSecret } =
    await c.req.json<{
      shopUrl: string;
      consumerKey: string;
      consumerSecret: string;
    }>();

  if (!shopUrl || !consumerKey || !consumerSecret) {
    return c.json(
      { error: "shopUrl, consumerKey and consumerSecret are required" },
      400
    );
  }

  // Only allow calling out to a normal public https store URL. Without this the
  // endpoint is an SSRF vector into the host network.
  let storeUrl: URL;
  try {
    storeUrl = new URL(shopUrl);
  } catch {
    return c.json({ error: "Store URL is not a valid URL" }, 400);
  }
  const host = storeUrl.hostname.toLowerCase();
  const isPrivateHost =
    storeUrl.protocol !== "https:" ||
    host === "localhost" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    /^\d+\.\d+\.\d+\.\d+$/.test(host);
  if (isPrivateHost) {
    return c.json({ error: "Store URL must be a public https address" }, 400);
  }

  const db = getDb();
  const user = await db.query.users.findFirst({
    where: (u, { eq: e }) => e(u.id, session.user.id),
    columns: { tenantId: true },
  });
  if (!user?.tenantId) return c.json({ error: "No tenant found" }, 400);
  const tenantId = user.tenantId;

  // Verify credentials by fetching store system status
  try {
    const basic = Buffer.from(
      `${consumerKey}:${consumerSecret}`
    ).toString("base64");
    const res = await fetch(
      `${storeUrl.origin}/wp-json/wc/v3/system_status`,
      {
        headers: { Authorization: `Basic ${basic}` },
        signal: AbortSignal.timeout(15000),
      }
    );
    if (!res.ok) throw new Error("Invalid credentials");
  } catch {
    return c.json(
      {
        error:
          "Could not connect. Check your store URL and API keys.",
      },
      400
    );
  }

  // Check if a WooCommerce channel already exists for this tenant
  const existing = await db.query.channels.findFirst({
    where: (ch, { eq: e, and: a }) =>
      a(e(ch.tenantId, tenantId), e(ch.type, "woocommerce")),
  });

  const credentials = encryptCredentials({
    shopUrl,
    consumerKey,
    consumerSecret,
  });

  if (existing) {
    await db
      .update(channels)
      .set({
        credentials,
        status: "connected",
        lastSyncAt: new Date(),
      })
      .where(eq(channels.id, existing.id));
  } else {
    await db.insert(channels).values({
      tenantId,
      type: "woocommerce",
      name: "WooCommerce",
      status: "connected",
      credentials,
      lastSyncAt: new Date(),
    });
  }

  return c.json({ success: true });
});

export { woo as wooCommerceRoutes };
