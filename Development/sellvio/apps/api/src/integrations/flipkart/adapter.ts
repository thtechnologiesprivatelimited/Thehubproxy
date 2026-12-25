import type {
  ChannelAdapter,
  ChannelProduct,
  ChannelOrder,
} from "../_base/channel-adapter";
import crypto from "crypto";

const FLIPKART_API_BASE = "https://api.flipkart.net/sellers";
const FLIPKART_OAUTH_BASE = "https://api.flipkart.net/oauth-service/oauth";

export type FlipkartTokens = {
  accessToken: string;
  refreshToken: string;
  /** Epoch ms. */
  expiresAt: number;
  refreshExpiresAt?: number;
};
const FLIPKART_TOKEN_URL =
  "https://api.flipkart.net/oauth-service/oauth/token";

function mapFlipkartStatus(status: string): string {
  const map: Record<string, string> = {
    APPROVED: "confirmed",
    PACKED: "processing",
    READY_TO_DISPATCH: "ready_to_ship",
    SHIPPED: "shipped",
    DELIVERED: "delivered",
    CANCELLED: "cancelled",
    RETURN_REQUESTED: "returned",
  };
  return map[status] || "pending";
}

export class FlipkartAdapter implements ChannelAdapter {
  readonly channelType = "flipkart";

  constructor() {
    // Flipkart uses application-level auth via exchangeToken
  }

  /**
   * Seller authorisation URL for the third-party flow.
   *
   * This is how every seller other than you connects. Self-access credentials
   * — the applicationId/secret pair from Manage Profile — are explicitly for a
   * seller's own software; Flipkart deactivates accounts that share them with
   * a third party, so they can never be collected through Sellvio.
   */
  getSellerAuthUrl(redirectUri: string, state: string): string {
    const params = new URLSearchParams({
      client_id: process.env.FLIPKART_PARTNER_CLIENT_ID || "",
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "Seller_Api",
      state,
    });
    return `${FLIPKART_OAUTH_BASE}/authorize?${params}`;
  }

  /**
   * Which Flipkart account a token belongs to.
   *
   * Flipkart's token response does not name the seller, so this asks the API.
   * Returns null when it cannot be determined — the caller then falls back to
   * a generated identifier rather than silently merging two accounts, which is
   * the failure this whole discriminator exists to prevent.
   *
   * Unverified against a live account: we have no partner credentials yet.
   */
  async getSellerId(accessToken: string): Promise<string | null> {
    try {
      const res: Response = await fetch(`${FLIPKART_API_BASE}/v3/seller/profile`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        sellerId?: string;
        seller_id?: string;
        id?: string;
      };
      return data.sellerId ?? data.seller_id ?? data.id ?? null;
    } catch {
      return null;
    }
  }

  /** Swap the authorisation code for a seller's tokens. */
  async exchangeAuthCode(
    code: string,
    redirectUri: string,
    state: string
  ): Promise<FlipkartTokens> {
    const clientId = process.env.FLIPKART_PARTNER_CLIENT_ID || "";
    const clientSecret = process.env.FLIPKART_PARTNER_CLIENT_SECRET || "";
    const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");

    const params = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      state,
    });

    const res: Response = await fetch(`${FLIPKART_OAUTH_BASE}/token?${params}`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${basic}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
    });

    if (!res.ok) {
      throw new Error(
        `Flipkart authorisation failed: ${res.status} ${await res.text()}`
      );
    }

    const data = (await res.json()) as {
      access_token: string;
      refresh_token: string;
      expires_in: number;
      refresh_token_expires_in?: number;
      scope?: string;
    };

    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: Date.now() + data.expires_in * 1000,
      refreshExpiresAt: data.refresh_token_expires_in
        ? Date.now() + data.refresh_token_expires_in * 1000
        : undefined,
    };
  }

  /**
   * Renew a seller's access token.
   *
   * Flipkart rotates the refresh token inside a 21-day window before it
   * expires. The new one must be persisted — keeping the old one works right
   * up until the day it does not, weeks later, with nothing to point at.
   */
  async refreshSellerToken(refreshToken: string): Promise<FlipkartTokens> {
    const clientId = process.env.FLIPKART_PARTNER_CLIENT_ID || "";
    const clientSecret = process.env.FLIPKART_PARTNER_CLIENT_SECRET || "";
    const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");

    const params = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      scope: "Seller_Api",
    });

    const res: Response = await fetch(`${FLIPKART_OAUTH_BASE}/token?${params}`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${basic}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
    });

    if (!res.ok) {
      throw new Error(`Flipkart token refresh failed: ${res.status}`);
    }

    const data = (await res.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in: number;
      refresh_token_expires_in?: number;
    };

    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? refreshToken,
      expiresAt: Date.now() + data.expires_in * 1000,
      refreshExpiresAt: data.refresh_token_expires_in
        ? Date.now() + data.refresh_token_expires_in * 1000
        : undefined,
    };
  }

  getAuthUrl(_sellerId: string, redirectUri: string): string {
    // Flipkart uses application-level auth, not per-seller OAuth
    // Seller enters their Application ID + Secret in settings
    return redirectUri + "?setup=flipkart";
  }

  async exchangeToken(
    applicationId: string,
    applicationSecret: string
  ): Promise<{ accessToken: string; scope: string }> {
    // Flipkart uses client_credentials grant
    const credentials = Buffer.from(
      `${applicationId}:${applicationSecret}`
    ).toString("base64");

    const res: Response = await fetch(FLIPKART_TOKEN_URL, {
      method: "POST",
      headers: {
        Authorization: `Basic ${credentials}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials&scope=Seller_Api",
    });

    if (!res.ok)
      throw new Error(`Flipkart token exchange failed: ${res.status}`);

    const data = (await res.json()) as {
      access_token: string;
      token_type: string;
      expires_in: number;
    };
    return { accessToken: data.access_token, scope: "Seller_Api" };
  }

  async pullProducts(
    accessToken: string,
    _sellerId: string
  ): Promise<ChannelProduct[]> {
    const products: ChannelProduct[] = [];

    const res: Response = await fetch(
      `${FLIPKART_API_BASE}/listings/v3/search`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          filter: { type: "My" },
          pagination: { pageNumber: 1, pageSize: 100 },
        }),
      }
    );

    if (!res.ok)
      throw new Error(`Flipkart listings fetch failed: ${res.status}`);

    const data = (await res.json()) as { listings: any[] };

    for (const listing of data.listings || []) {
      products.push({
        channelProductId: listing.listingId || listing.skuId,
        name: listing.title || listing.productTitle || "",
        sku: listing.skuId || "",
        price: listing.mrp || listing.sellingPrice || 0,
        description: listing.description || "",
        images: listing.imageUrls || [],
      });
    }

    return products;
  }

  async pullOrders(
    accessToken: string,
    _sellerId: string,
    sinceDate?: Date
  ): Promise<ChannelOrder[]> {
    const orders: ChannelOrder[] = [];

    // First call to get orders search URL
    const searchRes: Response = await fetch(
      `${FLIPKART_API_BASE}/orders/search`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          filter: {
            states: [
              "APPROVED",
              "PACKED",
              "READY_TO_DISPATCH",
              "SHIPPED",
              "DELIVERED",
              "CANCELLED",
            ],
            ...(sinceDate && {
              orderDate: { fromDate: sinceDate.toISOString() },
            }),
          },
        }),
      }
    );

    if (!searchRes.ok)
      throw new Error(`Flipkart orders search failed: ${searchRes.status}`);

    const searchData = (await searchRes.json()) as {
      nextPageUrl?: string;
      orderItems: any[];
    };

    const processItems = (items: any[]) => {
      for (const item of items || []) {
        orders.push({
          channelOrderId: item.orderId || item.orderItemId,
          orderNumber: item.orderId || "",
          status: mapFlipkartStatus(item.orderItemStatus || item.status),
          customerName: item.buyerDetails?.name || "Flipkart Buyer",
          customerPhone: item.buyerDetails?.phone,
          shippingAddress: item.deliveryAddress
            ? {
                address:
                  `${item.deliveryAddress.addressLine1 || ""} ${item.deliveryAddress.addressLine2 || ""}`.trim(),
                city: item.deliveryAddress.city || "",
                state: item.deliveryAddress.state || "",
                pincode: item.deliveryAddress.pinCode || "",
                country: "IN",
              }
            : undefined,
          lineItems: [
            {
              channelItemId: item.orderItemId || "",
              name: item.title || item.productTitle || "",
              sku: item.skuId || item.sku || "",
              quantity: item.quantity || 1,
              unitPrice:
                item.sellingPrice ||
                item.priceComponents?.sellingPrice ||
                0,
              totalPrice:
                (item.sellingPrice || 0) * (item.quantity || 1),
            },
          ],
          subtotal: item.sellingPrice || 0,
          shippingCharge: item.priceComponents?.shippingCharge || 0,
          totalAmount: item.totalPrice || item.sellingPrice || 0,
          paymentStatus: item.paymentType === "COD" ? "cod" : "paid",
          paymentMethod: item.paymentType,
          orderedAt: new Date(
            item.orderDate || item.createdAt || Date.now()
          ),
        });
      }
    };

    processItems(searchData.orderItems);
    // Flipkart pagination: follow nextPageUrl if available
    // Skipping pagination for brevity — production would follow nextPageUrl

    return orders;
  }

  async pushInventory(
    accessToken: string,
    _sellerId: string,
    sku: string,
    quantity: number
  ): Promise<void> {
    const res: Response = await fetch(
      `${FLIPKART_API_BASE}/listings/v3/update`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          [sku]: {
            attributeValues: {
              stock_count: [{ value: quantity }],
            },
          },
        }),
      }
    );

    if (!res.ok)
      throw new Error(`Flipkart inventory update failed: ${res.status}`);
  }

  async pushProduct(
    accessToken: string,
    _domain: string,
    product: any
  ): Promise<{ channelProductId: string }> {
    const listing = {
      product_id: product.sku,
      price: {
        mrp: product.mrp || product.price,
        selling_price: product.price,
        currency: "INR",
      },
      listing_status: "ACTIVE",
      stock: { count: 0 }, // Will be set via pushInventory
      description: product.description || product.name,
    };

    const res: Response = await fetch(
      `${FLIPKART_API_BASE}/listings/v3/update`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ listings: [listing] }),
      }
    );

    if (!res.ok)
      throw new Error(`Flipkart create listing failed: ${res.status}`);
    return { channelProductId: product.sku };
  }

  async updateProduct(
    accessToken: string,
    _domain: string,
    channelProductId: string,
    updates: any
  ): Promise<void> {
    const updatePayload: any = {};
    if (updates.price !== undefined) {
      updatePayload.price = {
        selling_price: updates.price,
        currency: "INR",
      };
    }
    if (updates.description) {
      updatePayload.description = updates.description;
    }

    const res: Response = await fetch(
      `${FLIPKART_API_BASE}/listings/v3/update`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          [channelProductId]: { attributeValues: updatePayload },
        }),
      }
    );

    if (!res.ok)
      throw new Error(`Flipkart update listing failed: ${res.status}`);
  }

  async deleteProduct(
    accessToken: string,
    _domain: string,
    channelProductId: string
  ): Promise<void> {
    // Flipkart doesn't have a direct delete — deactivate the listing
    const res: Response = await fetch(
      `${FLIPKART_API_BASE}/listings/v3/update`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          [channelProductId]: {
            attributeValues: { listing_status: [{ value: "INACTIVE" }] },
          },
        }),
      }
    );

    if (!res.ok)
      throw new Error(`Flipkart deactivate listing failed: ${res.status}`);
  }

  async pushOrderStatus(
    accessToken: string,
    _domain: string,
    channelOrderId: string,
    status: string,
    trackingNumber?: string,
    courierName?: string
  ): Promise<void> {
    if (status === "shipped") {
      const res: Response = await fetch(
        `${FLIPKART_API_BASE}/orders/dispatch`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            orderItems: [
              {
                orderItemId: channelOrderId,
                trackingId: trackingNumber || "",
                courierName: courierName || "",
                dispatchStatus: "SHIPPED",
              },
            ],
          }),
        }
      );

      if (!res.ok)
        throw new Error(`Flipkart dispatch failed: ${res.status}`);
    } else if (status === "cancelled") {
      const res: Response = await fetch(
        `${FLIPKART_API_BASE}/orders/cancel`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            orderItems: [
              {
                orderItemId: channelOrderId,
                reason: "Seller cancelled",
              },
            ],
          }),
        }
      );

      if (!res.ok)
        throw new Error(`Flipkart cancel failed: ${res.status}`);
    }
  }

  verifyWebhook(
    rawBody: string,
    signature: string,
    secret: string
  ): boolean {
    const hash = crypto
      .createHmac("sha256", secret)
      .update(rawBody)
      .digest("hex");
    return hash === signature;
  }
}

export const flipkartAdapter = new FlipkartAdapter();
