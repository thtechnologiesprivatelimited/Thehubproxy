import { Hono } from "hono";
import { razorpayAdapter } from "./adapter";
import { getDb } from "../../lib/db";
import { tenants } from "@repo/db/schema";
import { eq } from "drizzle-orm";

type HonoVars = { webhookBody: any };
const webhooks = new Hono<{ Variables: HonoVars }>();

// Verify webhook
webhooks.use("/*", async (c, next) => {
  const signature = c.req.header("X-Razorpay-Signature") || "";
  const rawBody = await c.req.text();
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;

  if (!secret) {
    console.error("[Razorpay Webhook] No webhook secret configured. Rejecting request.");
    return c.json({ error: "Webhook not configured" }, 500);
  }

  if (!razorpayAdapter.verifyWebhookSignature(rawBody, signature, secret)) {
    return c.json({ error: "Invalid signature" }, 401);
  }

  let parsedBody;
  try {
    parsedBody = JSON.parse(rawBody);
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }
  c.set("webhookBody", parsedBody);
  await next();
  return;
});

webhooks.post("/", async (c) => {
  const event = c.get("webhookBody");
  const db = getDb();

  switch (event.event) {
    case "subscription.activated":
    case "subscription.charged": {
      // Subscription is active — update tenant plan
      const subscription = event.payload?.subscription?.entity;
      const email = subscription?.notes?.email;

      if (email) {
        const user = await db.query.users.findFirst({
          where: (u, { eq: e }) => e(u.email, email),
        });

        if (user?.tenantId) {
          // Determine plan from amount using explicit mapping
          const amount = (subscription.plan?.item?.amount || 0) / 100;
          const planMap: Record<number, { plan: string; limit: number }> = {
            999: { plan: "starter", limit: 750 },
            2499: { plan: "growth", limit: 3000 },
            4999: { plan: "professional", limit: 7500 },
            7999: { plan: "scale", limit: 15000 },
          };
          const matched = planMap[amount];

          if (!matched) {
            console.warn(
              `[Razorpay Webhook] Unknown plan amount: ₹${amount} for user ${email}. Skipping plan update.`
            );
            break;
          }

          await db.update(tenants).set({
            plan: matched.plan as any,
            monthlyOrderLimit: matched.limit,
          }).where(eq(tenants.id, user.tenantId));
        }
      }
      break;
    }

    case "subscription.cancelled":
    case "subscription.completed": {
      // Subscription ended — downgrade to free
      const subscription = event.payload?.subscription?.entity;
      const email = subscription?.notes?.email;

      if (email) {
        const user = await db.query.users.findFirst({
          where: (u, { eq: e }) => e(u.email, email),
        });

        if (user?.tenantId) {
          await db.update(tenants).set({
            plan: "free",
            monthlyOrderLimit: 200,
          }).where(eq(tenants.id, user.tenantId));
        }
      }
      break;
    }
  }

  return c.json({ ok: true });
});

export { webhooks as razorpayWebhookRoutes };
