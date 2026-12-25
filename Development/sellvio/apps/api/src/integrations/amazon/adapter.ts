import type {
  ChannelAdapter,
  ChannelProduct,
  ChannelOrder,
} from "../_base/channel-adapter";
import crypto from "crypto";

// Amazon India is served by the EU region, not Far East. The geography is
// misleading: sellingpartnerapi-fe covers Japan, Australia and Singapore only,
// while amazon.in sits in Europe alongside the UK, UAE and Saudi marketplaces.
// Pointing at -fe with an India marketplace ID fails every call.
const SP_API_LIVE = "https://sellingpartnerapi-eu.amazon.com";
const SP_API_SANDBOX = "https://sandbox.sellingpartnerapi-eu.amazon.com";

/**
 * The sandbox lets the connector be exercised before Amazon grants production
 * access — same credentials, same code path, mock responses.
 *
 * Read per call rather than captured at module load, so flipping the
 * environment variable does not require a code change to take effect.
 */
function spApiBase(): string {
  return process.env.AMAZON_SP_SANDBOX === "true"
    ? SP_API_SANDBOX
    : SP_API_LIVE;
}

export function isAmazonSandbox(): boolean {
  return process.env.AMAZON_SP_SANDBOX === "true";
}
const LWA_TOKEN_URL = "https://api.amazon.com/auth/o2/token";
const MARKETPLACE_ID_IN = "A21TJRUUN4KGV"; // Amazon India

function mapAmazonStatus(status: string): string {
  const map: Record<string, string> = {
    Pending: "pending",
    Unshipped: "confirmed",
    PartiallyShipped: "processing",
    Shipped: "shipped",
    Delivered: "delivered",
    Canceled: "cancelled",
    Unfulfillable: "cancelled",
    InvoiceUnconfirmed: "pending",
  };
  return map[status] || "pending";
}

export class AmazonAdapter implements ChannelAdapter {
  readonly channelType = "amazon";

  private clientId: string;
  private clientSecret: string;
  /**
   * The Solution Provider Portal application id (amzn1.sellerapps.app...).
   *
   * Not the same value as the LWA client id, though both live in the same
   * portal. The consent screen takes this one; the token exchange takes the LWA
   * pair. Passing the LWA client id to the consent URL — which is what this
   * adapter used to do — produces an authorization page that always fails.
   */
  private appId: string;

  constructor() {
    this.clientId = process.env.AMAZON_SP_CLIENT_ID || "";
    this.clientSecret = process.env.AMAZON_SP_CLIENT_SECRET || "";
    this.appId = process.env.AMAZON_SP_APP_ID || "";
  }

  getAuthUrl(_sellerId: string, redirectUri: string): string {
    if (!this.appId) {
      throw new Error(
        "AMAZON_SP_APP_ID is not set. The consent screen needs the Solution Provider app id (amzn1.sellerapps.app...), which is a different value from AMAZON_SP_CLIENT_ID."
      );
    }
    const params = new URLSearchParams({
      application_id: this.appId,
      redirect_uri: redirectUri,
      state: crypto.randomBytes(16).toString("hex"),
    });
    return `https://sellercentral.amazon.in/apps/authorize/consent?${params}`;
  }

  async exchangeToken(
    code: string,
    _sellerId: string
  ): Promise<{ accessToken: string; scope: string }> {
    const res: Response = await fetch(LWA_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: this.clientId,
        client_secret: this.clientSecret,
      }),
    });

    if (!res.ok)
      throw new Error(`Amazon token exchange failed: ${res.status}`);

    const data = (await res.json()) as {
      access_token: string;
      refresh_token: string;
      token_type: string;
    };

    // Store refresh_token as the main credential — access tokens expire in 1hr
    return { accessToken: data.refresh_token, scope: "sellingpartnerapi" };
  }

  private async getAccessToken(refreshToken: string): Promise<string> {
    const res: Response = await fetch(LWA_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: this.clientId,
        client_secret: this.clientSecret,
      }),
    });

    if (!res.ok)
      throw new Error(`Amazon token refresh failed: ${res.status}`);

    const data = (await res.json()) as { access_token: string };
    return data.access_token;
  }

  async pullProducts(
    refreshToken: string,
    _sellerId: string
  ): Promise<ChannelProduct[]> {
    const accessToken = await this.getAccessToken(refreshToken);
    const products: ChannelProduct[] = [];
    let nextToken: string | undefined;

    do {
      const params = new URLSearchParams({
        marketplaceIds: MARKETPLACE_ID_IN,
        pageSize: "20",
        includedData: "summaries,images",
      });
      if (nextToken) params.set("pageToken", nextToken);

      const res: Response = await fetch(
        `${spApiBase()}/catalog/2022-04-01/items?${params}`,
        { headers: { "x-amz-access-token": accessToken } }
      );

      if (!res.ok)
        throw new Error(`Amazon catalog fetch failed: ${res.status}`);

      const data = (await res.json()) as {
        items: any[];
        pagination?: { nextToken?: string };
      };

      for (const item of data.items || []) {
        const summary = item.summaries?.[0];
        const image = item.images?.[0]?.images?.[0];
        products.push({
          channelProductId: item.asin,
          name: summary?.itemName || "",
          sku: summary?.modelNumber || item.asin,
          price: 0, // Price not available in catalog API — comes from listings
          description: "",
          images: image ? [image.link] : [],
        });
      }

      nextToken = data.pagination?.nextToken;
    } while (nextToken);

    return products;
  }

  /**
   * Order line items, which the Orders list call does not include.
   *
   * Without this every Amazon order lands with nothing in it: no SKUs for the
   * packer, no cost of goods, and so no profit. It is a separate request per
   * order because Amazon offers no bulk form.
   *
   * The orderItems operation is rate limited to roughly one call every two
   * seconds, so these run sequentially and a failure on one order degrades to
   * an empty item list rather than failing the whole sync.
   */
  private async getOrderItems(
    accessToken: string,
    amazonOrderId: string
  ): Promise<ChannelOrder["lineItems"]> {
    try {
      const res: Response = await fetch(
        `${spApiBase()}/orders/v0/orders/${encodeURIComponent(amazonOrderId)}/orderItems`,
        { headers: { "x-amz-access-token": accessToken } }
      );
      if (!res.ok) return [];

      const data = (await res.json()) as {
        payload?: { OrderItems?: any[] };
      };

      return (data.payload?.OrderItems || []).map((it) => {
        const qty = Number(it.QuantityOrdered ?? 1) || 1;
        const total = parseFloat(it.ItemPrice?.Amount ?? "0");
        return {
          channelItemId: it.OrderItemId,
          name: it.Title || it.SellerSKU || "Item",
          sku: it.SellerSKU || it.ASIN || "",
          quantity: qty,
          // Amazon reports the line total, not the unit price.
          unitPrice: qty > 0 ? Math.round((total / qty) * 100) / 100 : total,
          totalPrice: total,
        };
      });
    } catch {
      return [];
    }
  }

  async pullOrders(
    refreshToken: string,
    _sellerId: string,
    sinceDate?: Date
  ): Promise<ChannelOrder[]> {
    const accessToken = await this.getAccessToken(refreshToken);
    const orders: ChannelOrder[] = [];
    let nextToken: string | undefined;

    const createdAfter = sinceDate
      ? sinceDate.toISOString()
      : new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

    do {
      const params = new URLSearchParams({
        MarketplaceIds: MARKETPLACE_ID_IN,
        CreatedAfter: createdAfter,
        MaxResultsPerPage: "100",
      });
      if (nextToken) params.set("NextToken", nextToken);

      const res: Response = await fetch(
        `${spApiBase()}/orders/v0/orders?${params}`,
        { headers: { "x-amz-access-token": accessToken } }
      );

      if (!res.ok)
        throw new Error(`Amazon orders fetch failed: ${res.status}`);

      const data = (await res.json()) as {
        payload: { Orders: any[]; NextToken?: string };
      };

      for (const o of data.payload?.Orders || []) {
        const shipping = o.ShippingAddress;
        orders.push({
          channelOrderId: o.AmazonOrderId,
          orderNumber: o.AmazonOrderId,
          status: mapAmazonStatus(o.OrderStatus),
          customerName:
            o.BuyerInfo?.BuyerName || shipping?.Name || "Amazon Buyer",
          customerEmail: o.BuyerInfo?.BuyerEmail,
          customerPhone: shipping?.Phone,
          shippingAddress: shipping
            ? {
                address:
                  `${shipping.AddressLine1 || ""} ${shipping.AddressLine2 || ""}`.trim(),
                city: shipping.City || "",
                state: shipping.StateOrRegion || "",
                pincode: shipping.PostalCode || "",
                country: shipping.CountryCode || "IN",
              }
            : undefined,
          lineItems: await this.getOrderItems(accessToken, o.AmazonOrderId),
          subtotal: parseFloat(o.OrderTotal?.Amount || "0"),
          shippingCharge: 0,
          totalAmount: parseFloat(o.OrderTotal?.Amount || "0"),
          paymentStatus: o.PaymentMethod === "COD" ? "cod" : "paid",
          paymentMethod: o.PaymentMethod,
          orderedAt: new Date(o.PurchaseDate),
        });
      }

      nextToken = data.payload?.NextToken;
    } while (nextToken);

    return orders;
  }

  async pushInventory(
    refreshToken: string,
    _sellerId: string,
    sku: string,
    quantity: number
  ): Promise<void> {
    const accessToken = await this.getAccessToken(refreshToken);

    // Create a JSON_LISTINGS_FEED to update inventory
    const feedContent = JSON.stringify({
      header: { sellerId: "", version: "2.0", issueLocale: "en_US" },
      messages: [
        {
          messageId: 1,
          sku,
          operationType: "PARTIAL_UPDATE",
          productType: "PRODUCT",
          attributes: {
            fulfillment_availability: [
              {
                fulfillment_channel_code: "DEFAULT",
                quantity,
              },
            ],
          },
        },
      ],
    });

    // Step 1: Create feed document to get a pre-signed upload URL
    const docRes: Response = await fetch(
      `${spApiBase()}/feeds/2021-06-30/documents`,
      {
        method: "POST",
        headers: {
          "x-amz-access-token": accessToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ contentType: "application/json" }),
      }
    );

    if (!docRes.ok)
      throw new Error(
        `Amazon feed document creation failed: ${docRes.status}`
      );

    const docData = (await docRes.json()) as {
      feedDocumentId: string;
      url: string;
    };

    // Step 2: Upload feed content to the pre-signed URL
    await fetch(docData.url, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: feedContent,
    });

    // Step 3: Submit the feed referencing the uploaded document
    const feedRes: Response = await fetch(
      `${spApiBase()}/feeds/2021-06-30/feeds`,
      {
        method: "POST",
        headers: {
          "x-amz-access-token": accessToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          feedType: "JSON_LISTINGS_FEED",
          marketplaceIds: [MARKETPLACE_ID_IN],
          inputFeedDocumentId: docData.feedDocumentId,
        }),
      }
    );

    if (!feedRes.ok)
      throw new Error(`Amazon feed submission failed: ${feedRes.status}`);
  }

  async pushProduct(
    refreshToken: string,
    sellerId: string,
    product: any
  ): Promise<{ channelProductId: string }> {
    const accessToken = await this.getAccessToken(refreshToken);

    // Amazon uses Listings API
    const listingData = {
      productType: product.category || "PRODUCT",
      attributes: {
        item_name: [{ value: product.name }],
        external_product_id: [{ value: product.sku, type: "seller_defined" }],
        list_price: [{ value: product.price, currency: "INR" }],
        item_weight: product.weight
          ? [{ value: product.weight, unit: "kilograms" }]
          : undefined,
        product_description: product.description
          ? [{ value: product.description }]
          : undefined,
      },
    };

    const res: Response = await fetch(
      `${spApiBase()}/listings/2021-08-01/items/${sellerId}/${encodeURIComponent(product.sku)}`,
      {
        method: "PUT",
        headers: {
          "x-amz-access-token": accessToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(listingData),
      }
    );

    if (!res.ok)
      throw new Error(`Amazon create listing failed: ${res.status}`);
    const data = (await res.json()) as { sku?: string };
    return { channelProductId: data.sku || product.sku };
  }

  async updateProduct(
    refreshToken: string,
    sellerId: string,
    channelProductId: string,
    updates: any
  ): Promise<void> {
    const accessToken = await this.getAccessToken(refreshToken);

    const patches: any[] = [];
    if (updates.name)
      patches.push({
        op: "replace",
        path: "/attributes/item_name",
        value: [{ value: updates.name }],
      });
    if (updates.price !== undefined)
      patches.push({
        op: "replace",
        path: "/attributes/list_price",
        value: [{ value: updates.price, currency: "INR" }],
      });

    if (patches.length === 0) return;

    const res: Response = await fetch(
      `${spApiBase()}/listings/2021-08-01/items/${sellerId}/${encodeURIComponent(channelProductId)}`,
      {
        method: "PATCH",
        headers: {
          "x-amz-access-token": accessToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ productType: "PRODUCT", patches }),
      }
    );

    if (!res.ok)
      throw new Error(`Amazon update listing failed: ${res.status}`);
  }

  async deleteProduct(
    refreshToken: string,
    sellerId: string,
    channelProductId: string
  ): Promise<void> {
    const accessToken = await this.getAccessToken(refreshToken);

    const res: Response = await fetch(
      `${spApiBase()}/listings/2021-08-01/items/${sellerId}/${encodeURIComponent(channelProductId)}`,
      {
        method: "DELETE",
        headers: { "x-amz-access-token": accessToken },
      }
    );

    if (!res.ok)
      throw new Error(`Amazon delete listing failed: ${res.status}`);
  }

  async pushOrderStatus(
    refreshToken: string,
    _sellerId: string,
    channelOrderId: string,
    status: string,
    trackingNumber?: string,
    courierName?: string
  ): Promise<void> {
    if (status !== "shipped") return; // Amazon only accepts ship confirmations

    const accessToken = await this.getAccessToken(refreshToken);

    const feedData = {
      header: {
        sellerId: _sellerId,
        version: "2.0",
        issueLocale: "en_US",
      },
      messages: [
        {
          messageId: 1,
          orderFulfillment: {
            amazonOrderId: channelOrderId,
            fulfillmentDate: new Date().toISOString(),
            carrierName: courierName || "Other",
            shippingMethod: "Standard",
            shipperTrackingNumber: trackingNumber || "",
          },
        },
      ],
    };

    // Step 1: Create feed document
    const docRes: Response = await fetch(
      `${spApiBase()}/feeds/2021-06-30/documents`,
      {
        method: "POST",
        headers: {
          "x-amz-access-token": accessToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ contentType: "application/json" }),
      }
    );

    if (!docRes.ok) return;

    const doc = (await docRes.json()) as {
      feedDocumentId: string;
      url: string;
    };

    // Step 2: Upload feed
    await fetch(doc.url, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(feedData),
    });

    // Step 3: Submit feed
    await fetch(`${spApiBase()}/feeds/2021-06-30/feeds`, {
      method: "POST",
      headers: {
        "x-amz-access-token": accessToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        feedType: "POST_ORDER_FULFILLMENT_DATA",
        inputFeedDocumentId: doc.feedDocumentId,
        marketplaceIds: [MARKETPLACE_ID_IN],
      }),
    });
  }

  verifyWebhook(
    rawBody: string,
    _signature: string,
    _secret: string
  ): boolean {
    // Amazon uses SQS/EventBridge for notifications, not traditional webhooks.
    // For now, just verify the payload is valid JSON.
    try {
      JSON.parse(rawBody);
      return true;
    } catch {
      return false;
    }
  }
}

export const amazonAdapter = new AmazonAdapter();
