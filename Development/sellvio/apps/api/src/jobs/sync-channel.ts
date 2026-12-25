import { inngest } from "../lib/inngest";
import { syncShopifyProducts, syncShopifyOrders } from "../integrations/shopify/sync";

/**
 * Background job: sync a channel's products and orders.
 * Triggered when a channel is first connected or a manual re-sync is requested.
 */
export const syncChannel = inngest.createFunction(
  {
    id: "sync-channel",
    retries: 3,
  },
  { event: "channel/sync.requested" },
  async ({ event }) => {
    const { channelId, tenantId } = event.data;

    const [products, orders] = await Promise.all([
      syncShopifyProducts(channelId, tenantId),
      syncShopifyOrders(channelId, tenantId),
    ]);

    return { products, orders };
  }
);
