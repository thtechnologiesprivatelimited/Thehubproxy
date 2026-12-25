import type {
  ChannelAdapter,
  ChannelProduct,
  ChannelOrder,
} from "../_base/channel-adapter";
import type { BecknContext } from "./types";
import crypto from "crypto";

const ONDC_REGISTRY =
  process.env.ONDC_REGISTRY_URL || "https://staging.registry.ondc.org";

export class OndcAdapter implements ChannelAdapter {
  readonly channelType = "ondc";

  private subscriberId: string;
  private subscriberUrl: string;
  private signingKey: string;

  constructor() {
    this.subscriberId = process.env.ONDC_SUBSCRIBER_ID || "";
    this.subscriberUrl = process.env.ONDC_SUBSCRIBER_URL || "";
    this.signingKey = process.env.ONDC_SIGNING_KEY || "";
  }

  getAuthUrl(_sellerId: string, _redirectUri: string): string {
    // ONDC doesn't use OAuth — sellers register through ONDC portal
    return "https://staging.ondc.org/seller/register";
  }

  async exchangeToken(
    _code: string,
    _sellerId: string
  ): Promise<{ accessToken: string; scope: string }> {
    // ONDC uses subscriber keys, not tokens
    return { accessToken: this.signingKey, scope: "ondc" };
  }

  async pullProducts(
    _accessToken: string,
    _sellerId: string
  ): Promise<ChannelProduct[]> {
    // ONDC is push-based — we push our catalog to the network
    // Products are served via /on_search responses
    return [];
  }

  async pullOrders(
    _accessToken: string,
    _sellerId: string,
    _sinceDate?: Date
  ): Promise<ChannelOrder[]> {
    // Orders come in via /on_confirm callbacks
    return [];
  }

  // Broadcast catalog update to ONDC registry
  async broadcastCatalogUpdate(
    products: Array<{
      id: string;
      name: string;
      price: string;
      description?: string | null;
      images?: string[];
      category?: string | null;
      quantity: number;
    }>
  ): Promise<void> {
    const registryUrl =
      process.env.ONDC_REGISTRY_URL || "https://staging.registry.ondc.org";

    const catalog = {
      context: this.createContext(
        "on_search",
        crypto.randomUUID(),
        crypto.randomUUID(),
        "",
        ""
      ),
      message: {
        catalog: {
          "bpp/descriptor": {
            name: "Sellvio Seller",
            short_desc: "Multichannel seller on Sellvio",
          },
          "bpp/providers": [
            {
              id: this.subscriberId,
              descriptor: { name: "Sellvio Seller" },
              items: products.map((p) => ({
                id: p.id,
                descriptor: {
                  name: p.name,
                  short_desc: p.description?.slice(0, 200) || "",
                  images: (p.images || []).map((url) => ({ url })),
                },
                price: {
                  currency: "INR",
                  value: p.price,
                },
                quantity: {
                  available: { count: p.quantity },
                },
                category_id: p.category || "",
              })),
            },
          ],
        },
      },
    };

    // Broadcast to ONDC registry
    try {
      await fetch(`${registryUrl}/subscribe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(catalog),
      });
    } catch {
      // Registry broadcast failures shouldn't crash the app
    }
  }

  async pushInventory(
    _accessToken: string,
    _sellerId: string,
    sku: string,
    quantity: number
  ): Promise<void> {
    // Broadcast updated quantity to ONDC
    // The actual /on_search response will serve the correct quantity from DB
    // This broadcast notifies buyer apps of the change
    await this.broadcastCatalogUpdate([
      {
        id: sku,
        name: "", // Minimal update
        price: "0",
        quantity,
      },
    ]).catch(() => {});
  }

  async pushProduct(
    _accessToken: string,
    _domain: string,
    product: any
  ): Promise<{ channelProductId: string }> {
    // ONDC doesn't need individual product push — catalog is served via /on_search
    // But we broadcast an incremental update to the registry
    await this.broadcastCatalogUpdate([
      {
        id: product.sku,
        name: product.name,
        price: String(product.price),
        description: product.description,
        images: product.images,
        category: product.category,
        quantity: 999, // Will be updated via pushInventory
      },
    ]);

    return { channelProductId: product.sku };
  }

  async updateProduct(
    _accessToken: string,
    _domain: string,
    _channelProductId: string,
    updates: any
  ): Promise<void> {
    // Broadcast catalog update with changed fields
    await this.broadcastCatalogUpdate([
      {
        id: _channelProductId,
        name: updates.name || "",
        price: updates.price ? String(updates.price) : "0",
        description: updates.description,
        images: updates.images,
        category: undefined,
        quantity: 999,
      },
    ]).catch(() => {});
  }

  async deleteProduct(): Promise<void> {
    // ONDC catalog removals are handled via incremental catalog updates
  }

  async pushOrderStatus(
    _accessToken: string,
    _sellerId: string,
    _channelOrderId: string,
    _status: string,
    _trackingNumber?: string,
    _courierName?: string
  ): Promise<void> {
    // ONDC order status updates are sent via /on_status callbacks
    // Will be implemented with Beckn protocol responses
  }

  verifyWebhook(
    _rawBody: string,
    _signature: string,
    _secret: string
  ): boolean {
    // ONDC uses Ed25519 signature verification
    // For staging, we'll accept all requests
    // Production will implement full Beckn auth header verification
    return true;
  }

  createContext(
    action: string,
    transactionId: string,
    messageId: string,
    bapId: string,
    bapUri: string
  ): BecknContext {
    return {
      domain: "nic2004:52110", // Retail
      country: "IND",
      city: "std:080",
      action,
      core_version: "1.2.0",
      bap_id: bapId,
      bap_uri: bapUri,
      bpp_id: this.subscriberId,
      bpp_uri: this.subscriberUrl,
      transaction_id: transactionId,
      message_id: messageId,
      timestamp: new Date().toISOString(),
    };
  }

  /** Registry URL for ONDC lookup/subscribe operations */
  get registryUrl(): string {
    return ONDC_REGISTRY;
  }
}

export const ondcAdapter = new OndcAdapter();
