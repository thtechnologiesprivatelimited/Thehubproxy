import { getDb } from "./db";
import { channels } from "@repo/db/schema";
import { eq } from "drizzle-orm";
import { encryptCredentials } from "./encryption";

const EXPIRY_BUFFER_MS = 5 * 60 * 1000; // 5 minutes before actual expiry

/**
 * Check whether the stored access token is still valid (with buffer).
 * Returns the token if valid, or null if refresh is needed.
 */
function getValidToken(credentials: Record<string, string>): string | null {
  if (!credentials.accessToken || !credentials.tokenExpiresAt) return null;
  const expiresAt = new Date(credentials.tokenExpiresAt);
  if (expiresAt > new Date(Date.now() + EXPIRY_BUFFER_MS)) {
    return credentials.accessToken;
  }
  return null;
}

/**
 * Persist updated credentials (with new access token + expiry) back to the DB.
 */
async function persistCredentials(
  channelId: string,
  updatedCreds: Record<string, string>
): Promise<void> {
  const db = getDb();
  await db
    .update(channels)
    .set({ credentials: encryptCredentials(updatedCreds), lastError: null })
    .where(eq(channels.id, channelId));
}

/**
 * Amazon SP-API: Use the stored refresh_token to obtain a fresh access_token.
 *
 * Amazon access tokens expire every 1 hour. The refresh token never expires.
 * We store the refresh token as `refreshToken` (or `accessToken` from the
 * initial OAuth exchange which actually returns the refresh token).
 */
export async function refreshAmazonToken(
  channelId: string,
  credentials: Record<string, string>
): Promise<string> {
  // Return cached token if still valid
  const cached = getValidToken(credentials);
  if (cached) return cached;

  // The initial OAuth exchange stores the refresh token in accessToken field
  const refreshToken = credentials.refreshToken || credentials.accessToken;
  if (!refreshToken) {
    throw new Error("No Amazon refresh token available");
  }

  const clientId = process.env.AMAZON_SP_CLIENT_ID || "";
  const clientSecret = process.env.AMAZON_SP_CLIENT_SECRET || "";

  if (!clientId || !clientSecret) {
    throw new Error("AMAZON_SP_CLIENT_ID or AMAZON_SP_CLIENT_SECRET not configured");
  }

  const res = await fetch("https://api.amazon.com/auth/o2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Amazon token refresh failed: ${res.status} ${body}`);
  }

  const data = (await res.json()) as {
    access_token: string;
    refresh_token?: string;
    expires_in?: number;
    token_type: string;
  };

  const newAccessToken = data.access_token;
  const expiresIn = data.expires_in || 3600; // default 1 hour
  const tokenExpiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();

  // Keep the refresh token intact, update access token + expiry
  const updatedCreds: Record<string, string> = {
    ...credentials,
    refreshToken: refreshToken,
    accessToken: newAccessToken,
    tokenExpiresAt,
  };

  await persistCredentials(channelId, updatedCreds);

  return newAccessToken;
}

/**
 * Flipkart Seller API: Use applicationId + applicationSecret (client credentials)
 * to obtain a fresh access token.
 *
 * Flipkart tokens typically expire in ~24 hours (86400 seconds).
 */
export async function refreshFlipkartToken(
  channelId: string,
  credentials: Record<string, string>
): Promise<string> {
  // Return cached token if still valid
  const cached = getValidToken(credentials);
  if (cached) return cached;

  // A seller-authorised channel renews with its own refresh token. Only
  // self-access channels re-issue from client credentials, and those exist for
  // one account: the operator's own.
  if (credentials.authMode === "seller_oauth") {
    if (!credentials.refreshToken) {
      throw new Error("Flipkart connection has no refresh token — reconnect required");
    }
    const { flipkartAdapter } = await import(
      "../integrations/flipkart/adapter"
    );
    const tokens = await flipkartAdapter.refreshSellerToken(
      credentials.refreshToken
    );

    await persistCredentials(channelId, {
      ...credentials,
      accessToken: tokens.accessToken,
      // Flipkart rotates this inside a 21-day window before expiry. Writing
      // the returned value back is what keeps a connection alive past that;
      // keeping the old one fails weeks later with nothing to point at.
      refreshToken: tokens.refreshToken,
      expiresAt: String(tokens.expiresAt),
      tokenExpiresAt: new Date(tokens.expiresAt).toISOString(),
      ...(tokens.refreshExpiresAt
        ? { refreshExpiresAt: String(tokens.refreshExpiresAt) }
        : {}),
    });

    return tokens.accessToken;
  }

  const appId = credentials.applicationId;
  const appSecret = credentials.applicationSecret;

  if (!appId || !appSecret) {
    throw new Error("Missing Flipkart applicationId or applicationSecret");
  }

  const auth = Buffer.from(`${appId}:${appSecret}`).toString("base64");

  const res = await fetch(
    "https://api.flipkart.net/oauth-service/oauth/token",
    {
      method: "POST",
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials&scope=Seller_Api",
    }
  );

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Flipkart token refresh failed: ${res.status} ${body}`);
  }

  const data = (await res.json()) as {
    access_token: string;
    token_type: string;
    expires_in?: number;
  };

  const newAccessToken = data.access_token;
  const expiresIn = data.expires_in || 86400; // default 24 hours
  const tokenExpiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();

  const updatedCreds: Record<string, string> = {
    ...credentials,
    accessToken: newAccessToken,
    tokenExpiresAt,
  };

  await persistCredentials(channelId, updatedCreds);

  return newAccessToken;
}
