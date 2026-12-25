import { Hono } from "hono";
import { meeshoAdapter } from "./adapter";
import { getDb } from "../../lib/db";
import { channels } from "@repo/db/schema";
import { eq } from "drizzle-orm";
import { auth } from "../../lib/auth";
import { encryptCredentials } from "../../lib/encryption";

const meesho = new Hono();

// Connect with API token from Meesho supplier dashboard
meesho.post("/connect", async (c) => {
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session?.user) return c.json({ error: "Unauthorized" }, 401);

  const body = (await c.req.json()) as { apiToken: string };

  if (!body.apiToken)
    return c.json({ error: "Missing API token" }, 400);

  try {
    await meeshoAdapter.exchangeToken(body.apiToken, "");

    const db = getDb();
    const user = await db.query.users.findFirst({
      where: (users, { eq: e }) => e(users.id, session.user.id),
      columns: { tenantId: true },
    });

    if (!user?.tenantId)
      return c.json({ error: "No tenant found" }, 400);

    const existing = await db.query.channels.findFirst({
      where: (ch, { eq: e, and: a }) =>
        a(e(ch.tenantId, user.tenantId!), e(ch.type, "meesho")),
    });

    if (existing) {
      await db
        .update(channels)
        .set({
          name: "Meesho",
          credentials: encryptCredentials({ apiToken: body.apiToken }),
          isActive: true,
          status: "connected",
          lastSyncAt: new Date(),
        })
        .where(eq(channels.id, existing.id));
    } else {
      await db.insert(channels).values({
        tenantId: user.tenantId,
        type: "meesho",
        name: "Meesho",
        credentials: encryptCredentials({ apiToken: body.apiToken }),
        isActive: true,
        status: "connected",
        lastSyncAt: new Date(),
      });
    }

    return c.json({ success: true });
  } catch (error) {
    return c.json({ error: "Invalid Meesho API token" }, 400);
  }
});

export { meesho as meeshoRoutes };
