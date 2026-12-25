import { Hono } from "hono";
import crypto from "crypto";
import { amazonAdapter } from "./adapter";
import { getDb } from "../../lib/db";
import { channels } from "@repo/db/schema";
import { eq } from "drizzle-orm";
import { auth } from "../../lib/auth";
import { encryptCredentials } from "../../lib/encryption";

const amazon = new Hono();

const PROXY_AUTH_PATH = "/api/integrations/amazon/auth";
const PROXY_CALLBACK_PATH = "/api/integrations/amazon/callback";

function frontendUrl(): string {
  return process.env.FRONTEND_URL || "http://localhost:3000";
}

/**
 * Amazon only ever hands control back to a host it already trusts, but this
 * value arrives in a query string, so treat it as attacker-supplied and pin it
 * to an Amazon domain before redirecting anyone to it.
 */
function isAmazonUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") return false;
    return /(^|\.)amazon\.[a-z.]+$/i.test(url.hostname);
  } catch {
    return false;
  }
}

// Step 1: Start OAuth — redirect to Amazon Seller Central.
//
// Two ways a seller arrives here:
//   - from inside Sellvio, already signed in, clicking Connect
//   - from Seller Central, cold, with no Sellvio session at all
//
// The second is the "authorization from Seller Central" flow. Amazon sends
// amazon_callback_uri and amazon_state, and expects to be handed straight back
// with our redirect_uri attached. Answering 401 there stranded the seller.
amazon.get("/auth", async (c) => {
  const session = await auth.api.getSession({ headers: c.req.raw.headers });

  // Every URL Amazon or the browser sees must live on the web origin, not the
  // API origin: the session cookie is set for the web app, and the API is
  // reached through its /api/integrations proxy. Sending the browser straight
  // to the API host means arriving with no cookie and a guaranteed 401.
  const selfUrl = new URL(PROXY_AUTH_PATH, frontendUrl());
  selfUrl.search = new URL(c.req.url).search;

  if (!session?.user) {
    // Send them through login and return here with Amazon's parameters intact,
    // so the authorisation resumes rather than starting over.
    const frontend = process.env.FRONTEND_URL || "http://localhost:3000";
    const login = new URL("/login", frontend);
    login.searchParams.set("redirect", selfUrl.toString());
    return c.redirect(login.toString());
  }

  const redirectUri = new URL(PROXY_CALLBACK_PATH, frontendUrl()).toString();

  const amazonCallbackUri = c.req.query("amazon_callback_uri");
  const amazonState = c.req.query("amazon_state");
  if (amazonCallbackUri && amazonState) {
    if (!isAmazonUrl(amazonCallbackUri)) {
      return c.json({ error: "Invalid callback URI" }, 400);
    }
    const back = new URL(amazonCallbackUri);
    back.searchParams.set("redirect_uri", redirectUri);
    back.searchParams.set("amazon_state", amazonState);
    back.searchParams.set("state", crypto.randomBytes(16).toString("hex"));
    return c.redirect(back.toString());
  }

  const authUrl = amazonAdapter.getAuthUrl("", redirectUri);
  return c.redirect(authUrl);
});

// Step 2: OAuth callback — exchange code for refresh token, save channel
amazon.get("/callback", async (c) => {
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session?.user) return c.json({ error: "Unauthorized" }, 401);

  const spapi_oauth_code = c.req.query("spapi_oauth_code");
  const selling_partner_id = c.req.query("selling_partner_id");

  if (!spapi_oauth_code)
    return c.json({ error: "Missing OAuth code" }, 400);

  try {
    const { accessToken } = await amazonAdapter.exchangeToken(
      spapi_oauth_code,
      selling_partner_id || ""
    );

    const db = getDb();
    const user = await db.query.users.findFirst({
      where: (users, { eq: e }) => e(users.id, session.user.id),
      columns: { tenantId: true },
    });

    if (!user?.tenantId)
      return c.json({ error: "No tenant found" }, 400);

    // Check if channel already exists for this tenant + amazon
    // Match on the seller account, not just the channel type. A seller with
    // two Amazon accounts used to have the second silently replace the first.
    const accountId = selling_partner_id || null;
    const existing = await db.query.channels.findFirst({
      where: (ch, { eq: e, and: a, isNull: n }) =>
        a(
          e(ch.tenantId, user.tenantId!),
          e(ch.type, "amazon"),
          accountId ? e(ch.externalAccountId, accountId) : n(ch.externalAccountId)
        ),
    });

    if (existing) {
      await db
        .update(channels)
        .set({
          name: selling_partner_id || "Amazon India",
          externalAccountId: accountId,
          credentials: encryptCredentials({
            refreshToken: accessToken,
            sellerId: selling_partner_id || "",
          }),
          isActive: true,
          status: "connected",
          lastSyncAt: new Date(),
        })
        .where(eq(channels.id, existing.id));
    } else {
      await db.insert(channels).values({
        tenantId: user.tenantId,
        type: "amazon",
        name: selling_partner_id || "Amazon India",
        externalAccountId: accountId,
        credentials: encryptCredentials({
          refreshToken: accessToken,
          sellerId: selling_partner_id || "",
        }),
        isActive: true,
        status: "connected",
        lastSyncAt: new Date(),
      });
    }

    const frontendUrl =
      process.env.FRONTEND_URL || "http://localhost:3000";
    return c.redirect(`${frontendUrl}/channels?connected=amazon`);
  } catch (error) {
    console.error("Amazon OAuth error:", error);
    const frontendUrl =
      process.env.FRONTEND_URL || "http://localhost:3000";
    return c.redirect(
      `${frontendUrl}/channels?error=amazon_auth_failed`
    );
  }
});

export { amazon as amazonRoutes };
