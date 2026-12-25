import { Hono } from "hono";
import { shopifyAdapter } from "./adapter";
import { inngest } from "../../lib/inngest";
import { getDb } from "../../lib/db";
import { channels } from "@repo/db/schema";
import { eq } from "drizzle-orm";
import { encryptCredentials } from "../../lib/encryption";
import crypto from "crypto";

const shopify = new Hono();

// Generate a signed state token containing userId + tenantId
function createStateToken(userId: string, tenantId: string): string {
  const data = JSON.stringify({ userId, tenantId, ts: Date.now() });
  const secret = process.env.BETTER_AUTH_SECRET || "sellvio";
  const signature = crypto.createHmac("sha256", secret).update(data).digest("hex");
  const encoded = Buffer.from(data).toString("base64url");
  return `${encoded}.${signature}`;
}

function verifyStateToken(state: string): { userId: string; tenantId: string } | null {
  try {
    const [encoded, signature] = state.split(".");
    if (!encoded || !signature) return null;
    const data = Buffer.from(encoded, "base64url").toString();
    const secret = process.env.BETTER_AUTH_SECRET || "sellvio";
    const expected = crypto.createHmac("sha256", secret).update(data).digest("hex");
    if (signature !== expected) return null;
    const parsed = JSON.parse(data);
    // Reject tokens older than 1 hour
    if (Date.now() - parsed.ts > 3600000) return null;
    return { userId: parsed.userId, tenantId: parsed.tenantId };
  } catch {
    return null;
  }
}

// Step 1: Start OAuth — redirect to Shopify
// Called with ?shop=xxx&userId=xxx&tenantId=xxx (passed from frontend)
shopify.get("/auth", async (c) => {
  const shop = c.req.query("shop");
  const userId = c.req.query("userId");
  const tenantId = c.req.query("tenantId");

  if (!shop) return c.json({ error: "Missing shop parameter" }, 400);
  if (!userId || !tenantId) return c.json({ error: "Missing user info" }, 400);

  const redirectUri = `${process.env.BETTER_AUTH_URL || "http://localhost:8787"}/integrations/shopify/callback`;

  // Create signed state with user identity
  const state = createStateToken(userId, tenantId);
  const authUrl = shopifyAdapter.getAuthUrl(shop, redirectUri);

  // Append state to the auth URL
  const url = new URL(authUrl);
  url.searchParams.set("state", state);

  return c.redirect(url.toString());
});

// Step 2: OAuth callback — exchange code for token, save channel
shopify.get("/callback", async (c) => {
  const code = c.req.query("code");
  const shop = c.req.query("shop");
  const state = c.req.query("state");

  if (!code || !shop) return c.json({ error: "Missing code or shop" }, 400);
  if (!state) return c.json({ error: "Missing state" }, 400);

  // Verify state token to get user identity
  const identity = verifyStateToken(state);
  if (!identity) {
    const frontendUrl = process.env.FRONTEND_URL || "http://localhost:3000";
    return c.redirect(`${frontendUrl}/channels?error=invalid_state`);
  }

  try {
    const { accessToken, scope } = await shopifyAdapter.exchangeToken(code, shop);

    const db = getDb();

    // Check if channel already exists
    const existing = await db.query.channels.findFirst({
      where: (ch, { eq: e, and: a }) =>
        a(e(ch.tenantId, identity.tenantId), e(ch.type, "shopify")),
    });

    if (existing) {
      await db.update(channels).set({
        name: shop.replace(".myshopify.com", ""),
        storeUrl: shop,
        credentials: encryptCredentials({ accessToken, shop, scope }),
        isActive: true,
        status: "connected",
        lastSyncAt: new Date(),
      }).where(eq(channels.id, existing.id));
    } else {
      await db.insert(channels).values({
        tenantId: identity.tenantId,
        type: "shopify",
        name: shop.replace(".myshopify.com", ""),
        storeUrl: shop,
        credentials: encryptCredentials({ accessToken, shop, scope }),
        isActive: true,
        status: "connected",
        lastSyncAt: new Date(),
      });
    }

    // Trigger initial sync via Inngest background job
    const channelRecord = existing || await db.query.channels.findFirst({
      where: (ch, { eq: e, and: a }) =>
        a(e(ch.tenantId, identity.tenantId), e(ch.type, "shopify")),
    });

    if (channelRecord) {
      await inngest.send({
        name: "channel/sync.requested",
        data: { channelId: channelRecord.id, tenantId: identity.tenantId },
      });
    }

    const frontendUrl = process.env.FRONTEND_URL || "http://localhost:3000";
    return c.redirect(`${frontendUrl}/channels?connected=shopify`);
  } catch (error) {
    console.error("Shopify OAuth error:", error);
    const frontendUrl = process.env.FRONTEND_URL || "http://localhost:3000";
    return c.redirect(`${frontendUrl}/channels?error=shopify_auth_failed`);
  }
});

export { shopify as shopifyRoutes };
