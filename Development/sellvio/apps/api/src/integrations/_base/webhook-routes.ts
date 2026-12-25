import { Hono } from "hono";
import { getDb } from "../../lib/db";
import { decryptCredentials } from "../../lib/encryption";
import { ingestChannelOrder } from "../../lib/order-ingest";
import type { ChannelAdapter } from "./channel-adapter";

/**
 * One endpoint every push-based marketplace can deliver to.
 *
 * Until now the only receivers were Shopify's and Razorpay's, each hardcoded
 * to its own payload. A channel that pushes — Meesho does, and does not
 * support polling at all — had nowhere to send an order.
 *
 * The seller is identified by a token in the URL, never by anything in the
 * body: a body can claim to be any seller, a token has to have been issued.
 * Signature verification then proves the sender is the marketplace, using each
 * adapter's own scheme.
 */

const webhooks = new Hono();

async function getAdapter(type: string): Promise<ChannelAdapter | null> {
  switch (type) {
    case "meesho":
      return (await import("../meesho/adapter")).meeshoAdapter;
    case "amazon":
      return (await import("../amazon/adapter")).amazonAdapter;
    case "flipkart":
      return (await import("../flipkart/adapter")).flipkartAdapter;
    case "shopify":
      return (await import("../shopify/adapter")).shopifyAdapter;
    case "woocommerce":
      return (await import("../woocommerce/adapter")).wooCommerceAdapter;
    default:
      return null;
  }
}

webhooks.post("/c/:token", async (c) => {
  const token = c.req.param("token");
  if (!token || token.length < 16) return c.json({ error: "Not found" }, 404);

  const db = getDb();
  const channel = await db.query.channels.findFirst({
    where: (ch, { eq: e }) => e(ch.webhookToken, token),
  });
  // Deliberately indistinguishable from an unknown route: a wrong token should
  // not reveal that some other token would have worked.
  if (!channel) return c.json({ error: "Not found" }, 404);

  const rawBody = await c.req.text();
  const headers: Record<string, string> = {};
  c.req.raw.headers.forEach((v, k) => (headers[k.toLowerCase()] = v));

  const adapter = await getAdapter(channel.type);
  if (!adapter) return c.json({ error: "Channel does not accept webhooks" }, 400);

  const creds = channel.credentials
    ? decryptCredentials(channel.credentials as Record<string, string>)
    : {};
  const secret = creds.webhookSecret || creds.apiSecret || creds.applicationSecret || "";

  // Verified where the channel gave us a secret to verify against. Where it did
  // not, the URL token is the only thing standing between this and a forged
  // order, so say so loudly in the log rather than pretending it was checked.
  const signature =
    headers["x-signature"] ||
    headers["x-hub-signature-256"] ||
    headers["x-meesho-signature"] ||
    "";

  if (secret && signature) {
    const ok = adapter.verifyWebhook(rawBody, signature, secret);
    if (!ok) return c.json({ error: "Bad signature" }, 401);
  } else if (secret) {
    return c.json({ error: "Missing signature" }, 401);
  } else {
    console.warn(
      `[webhook] ${channel.type} channel ${channel.id} has no webhook secret — accepted on URL token alone`
    );
  }

  try {
    // A status change on an order we already have is the common case, so it is
    // checked first — treating it as a new order would create a duplicate.
    const status = adapter.parseWebhookStatus?.(rawBody, headers);
    if (status) {
      const order = await db.query.orders.findFirst({
        where: (o, { eq: e, and: a }) =>
          a(
            e(o.tenantId, channel.tenantId),
            e(o.channel, channel.type),
            e(o.channelOrderId, status.channelOrderId)
          ),
        columns: { id: true },
      });
      if (order) {
        const { recordStatusEvent } = await import(
          "../../modules/orders/status-events"
        );
        await recordStatusEvent(db, {
          tenantId: channel.tenantId,
          orderId: order.id,
          status: status.status,
          source: "marketplace",
          sourceRef: status.channelOrderId,
          raw: { via: "webhook" },
        });
        return c.json({ ok: true, handled: "status" });
      }
      // Unknown order — fall through in case the payload also describes it.
    }

    // An adapter with no parser at all is a gap in Sellvio, not a payload we
    // chose to ignore. Answering 200 there accepts the order and drops it, and
    // the marketplace never retries because we told it everything was fine.
    if (!adapter.parseWebhookOrder && !adapter.parseWebhookStatus) {
      console.error(
        `[webhook] ${channel.type} has no webhook parser — order dropped. Implement parseWebhookOrder on its adapter.`
      );
      return c.json(
        { error: `Webhooks are not implemented for ${channel.type}` },
        501
      );
    }

    const parsed = adapter.parseWebhookOrder?.(rawBody, headers);
    if (!parsed) {
      // Genuinely not an order event. Acknowledged on purpose: a marketplace
      // that gets an error retries forever over something we do not act on.
      return c.json({ ok: true, handled: "ignored" });
    }

    const result = await ingestChannelOrder(db, channel, parsed, {
      touchLastSync: true,
    });
    return c.json({
      ok: true,
      handled: result.created ? "order_created" : result.reason,
    });
  } catch (err) {
    console.error(`[webhook] ${channel.type} failed:`, err);
    // 500 so the marketplace retries — the order matters more than a tidy log.
    return c.json({ error: "Processing failed" }, 500);
  }
});

export { webhooks as genericWebhookRoutes };
