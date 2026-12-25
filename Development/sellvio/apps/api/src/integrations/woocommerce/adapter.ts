import type {
  ChannelAdapter,
  ChannelProduct,
  ChannelOrder,
} from "../_base/channel-adapter";
import crypto from "crypto";

/**
 * WooCommerce Channel Adapter
 *
 * WooCommerce uses REST API v3 with consumer key/secret (Basic Auth).
 * No OAuth flow — sellers generate API keys from WP Admin > WooCommerce > Settings > Advanced > REST API.
 *
 * accessToken format: "consumerKey:consumerSecret"
 * shopDomain format: full store URL e.g. "https://mystore.com"
 */
export class WooCommerceAdapter implements ChannelAdapter {
  readonly channelType = "woocommerce";

  private async wooFetch(
    shopUrl: string,
    consumerKey: string,
    consumerSecret: string,
    endpoint: string,
    method: string = "GET",
    body?: unknown
  ): Promise<any> {
    const url = `${shopUrl}/wp-json/wc/v3/${endpoint}`;
    const auth = Buffer.from(
      `${consumerKey}:${consumerSecret}`
    ).toString("base64");

    const res = await fetch(url, {
      method,
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
    });

    if (!res.ok) {
      throw new Error(`WooCommerce API error: ${res.status}`);
    }
    return res.json();
  }

  private parseAccessToken(accessToken: string): {
    consumerKey: string;
    consumerSecret: string;
  } {
    const colonIndex = accessToken.indexOf(":");
    if (colonIndex === -1) {
      throw new Error("Invalid WooCommerce access token format");
    }
    return {
      consumerKey: accessToken.substring(0, colonIndex),
      consumerSecret: accessToken.substring(colonIndex + 1),
    };
  }

  getAuthUrl(shopUrl: string, _redirectUri: string): string {
    // WooCommerce uses REST API keys, not OAuth.
    // Direct the user to the WP Admin keys page.
    return `${shopUrl}/wp-admin/admin.php?page=wc-settings&tab=advanced&section=keys`;
  }

  async exchangeToken(
    code: string,
    _shopDomain: string
  ): Promise<{ accessToken: string; scope: string }> {
    // WooCommerce doesn't use OAuth tokens -- the "code" here is the
    // consumer key:secret pair that was already provided.
    return { accessToken: code, scope: "read_write" };
  }

  async pullProducts(
    accessToken: string,
    shopDomain: string
  ): Promise<ChannelProduct[]> {
    const { consumerKey, consumerSecret } =
      this.parseAccessToken(accessToken);

    const products = await this.wooFetch(
      shopDomain,
      consumerKey,
      consumerSecret,
      "products?per_page=100"
    );

    return (products as any[]).map((p: any) => ({
      channelProductId: String(p.id),
      name: p.name,
      sku: p.sku || "",
      price: parseFloat(p.price || "0"),
      description: p.short_description || p.description || "",
      images: (p.images || []).map((img: any) => img.src),
      variants: (p.variations || []).map((v: any) => ({
        channelVariantId: String(v.id || v),
        sku: "",
        price: 0,
      })),
    }));
  }

  async pullOrders(
    accessToken: string,
    shopDomain: string,
    sinceDate?: Date
  ): Promise<ChannelOrder[]> {
    const { consumerKey, consumerSecret } =
      this.parseAccessToken(accessToken);

    let endpoint = "orders?per_page=100&status=any";
    if (sinceDate) {
      endpoint += `&after=${sinceDate.toISOString()}`;
    }

    const wooOrders = await this.wooFetch(
      shopDomain,
      consumerKey,
      consumerSecret,
      endpoint
    );

    return (wooOrders as any[]).map((o: any) => ({
      channelOrderId: String(o.id),
      orderNumber: String(o.number || o.id),
      status: mapWooStatus(o.status),
      customerName:
        `${o.billing?.first_name || ""} ${o.billing?.last_name || ""}`.trim() ||
        "Guest",
      customerEmail: o.billing?.email,
      customerPhone: o.billing?.phone,
      shippingAddress: o.shipping
        ? {
            address:
              `${o.shipping.address_1 || ""} ${o.shipping.address_2 || ""}`.trim(),
            city: o.shipping.city || "",
            state: o.shipping.state || "",
            pincode: o.shipping.postcode || "",
            country: o.shipping.country || "IN",
          }
        : undefined,
      lineItems: (o.line_items || []).map((li: any) => ({
        channelItemId: String(li.id),
        name: li.name,
        sku: li.sku || "",
        quantity: li.quantity,
        unitPrice: parseFloat(li.price || "0"),
        totalPrice: parseFloat(li.total || "0"),
      })),
      subtotal:
        parseFloat(o.total || "0") -
        parseFloat(o.shipping_total || "0"),
      shippingCharge: parseFloat(o.shipping_total || "0"),
      totalAmount: parseFloat(o.total || "0"),
      paymentStatus:
        o.status === "completed"
          ? "paid"
          : o.payment_method === "cod"
            ? "cod"
            : "paid",
      paymentMethod: o.payment_method || "prepaid",
      orderedAt: new Date(o.date_created),
    }));
  }

  async pushInventory(
    accessToken: string,
    shopDomain: string,
    sku: string,
    quantity: number
  ): Promise<void> {
    const { consumerKey, consumerSecret } =
      this.parseAccessToken(accessToken);

    // Find product by SKU
    const products = await this.wooFetch(
      shopDomain,
      consumerKey,
      consumerSecret,
      `products?sku=${encodeURIComponent(sku)}`
    );

    if (
      !products ||
      !Array.isArray(products) ||
      products.length === 0
    ) {
      return;
    }

    const productId = products[0].id;
    await this.wooFetch(
      shopDomain,
      consumerKey,
      consumerSecret,
      `products/${productId}`,
      "PUT",
      {
        stock_quantity: quantity,
        manage_stock: true,
      }
    );
  }

  async pushProduct(
    accessToken: string,
    shopUrl: string,
    product: any
  ): Promise<{ channelProductId: string }> {
    const { consumerKey, consumerSecret } =
      this.parseAccessToken(accessToken);

    const wooProduct = {
      name: product.name,
      type: product.variants?.length ? "variable" : "simple",
      regular_price: String(product.price),
      description: product.description || "",
      short_description: product.description?.slice(0, 200) || "",
      sku: product.sku,
      manage_stock: true,
      stock_quantity: 0,
      weight: product.weight ? String(product.weight) : undefined,
      images: (product.images || [])
        .filter((img: string) => img.startsWith("http"))
        .map((src: string) => ({ src })),
      categories: product.category ? [{ name: product.category }] : [],
    };

    const data = await this.wooFetch(
      shopUrl,
      consumerKey,
      consumerSecret,
      "products",
      "POST",
      wooProduct
    );
    return { channelProductId: String(data.id) };
  }

  async updateProduct(
    accessToken: string,
    shopUrl: string,
    channelProductId: string,
    updates: any
  ): Promise<void> {
    const { consumerKey, consumerSecret } =
      this.parseAccessToken(accessToken);

    const wooUpdates: any = {};
    if (updates.name) wooUpdates.name = updates.name;
    if (updates.price !== undefined)
      wooUpdates.regular_price = String(updates.price);
    if (updates.description) wooUpdates.description = updates.description;
    if (updates.images) {
      wooUpdates.images = updates.images
        .filter((img: string) => img.startsWith("http"))
        .map((src: string) => ({ src }));
    }

    await this.wooFetch(
      shopUrl,
      consumerKey,
      consumerSecret,
      `products/${channelProductId}`,
      "PUT",
      wooUpdates
    );
  }

  async deleteProduct(
    accessToken: string,
    shopUrl: string,
    channelProductId: string
  ): Promise<void> {
    const { consumerKey, consumerSecret } =
      this.parseAccessToken(accessToken);

    await this.wooFetch(
      shopUrl,
      consumerKey,
      consumerSecret,
      `products/${channelProductId}`,
      "DELETE"
    );
  }

  async pushOrderStatus(
    accessToken: string,
    shopUrl: string,
    channelOrderId: string,
    status: string
  ): Promise<void> {
    const { consumerKey, consumerSecret } =
      this.parseAccessToken(accessToken);

    const statusMap: Record<string, string> = {
      confirmed: "processing",
      shipped: "completed",
      delivered: "completed",
      cancelled: "cancelled",
    };
    const wooStatus = statusMap[status];
    if (!wooStatus) return;

    await this.wooFetch(
      shopUrl,
      consumerKey,
      consumerSecret,
      `orders/${channelOrderId}`,
      "PUT",
      { status: wooStatus }
    );
  }

  verifyWebhook(
    rawBody: string,
    signature: string,
    secret: string
  ): boolean {
    const hash = crypto
      .createHmac("sha256", secret)
      .update(rawBody)
      .digest("base64");
    return hash === signature;
  }
}

function mapWooStatus(status: string): string {
  const map: Record<string, string> = {
    pending: "pending",
    processing: "confirmed",
    "on-hold": "pending",
    completed: "delivered",
    cancelled: "cancelled",
    refunded: "returned",
    failed: "cancelled",
  };
  return map[status] || "pending";
}

export const wooCommerceAdapter = new WooCommerceAdapter();
