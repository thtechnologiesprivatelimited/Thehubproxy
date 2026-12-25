import type {
  ChannelAdapter,
  ChannelProduct,
  ChannelOrder,
} from "../_base/channel-adapter";
import crypto from "crypto";

const SHOPIFY_API_VERSION = "2024-01";

function sanitizeShop(shopDomain: string): string {
  return shopDomain.replace(/^https?:\/\//, "").replace(/\/$/, "");
}

function mapShopifyStatus(
  fulfillmentStatus: string | null,
  financialStatus: string
): string {
  if (fulfillmentStatus === "fulfilled") return "delivered";
  if (fulfillmentStatus === "partial") return "processing";
  if (financialStatus === "refunded") return "returned";
  if (financialStatus === "voided") return "cancelled";
  return "pending";
}

export class ShopifyAdapter implements ChannelAdapter {
  readonly channelType = "shopify";

  private apiKey: string;
  private apiSecret: string;
  private scopes: string;

  constructor() {
    this.apiKey = process.env.SHOPIFY_API_KEY || "";
    this.apiSecret = process.env.SHOPIFY_API_SECRET || "";
    this.scopes =
      "read_products,write_products,read_orders,write_orders,read_inventory,write_inventory";
  }

  getAuthUrl(shopDomain: string, redirectUri: string): string {
    const shop = sanitizeShop(shopDomain);
    const params = new URLSearchParams({
      client_id: this.apiKey,
      scope: this.scopes,
      redirect_uri: redirectUri,
      state: crypto.randomBytes(16).toString("hex"),
    });
    return `https://${shop}/admin/oauth/authorize?${params}`;
  }

  async exchangeToken(
    code: string,
    shopDomain: string
  ): Promise<{ accessToken: string; scope: string }> {
    const shop = sanitizeShop(shopDomain);
    const res = await fetch(`https://${shop}/admin/oauth/access_token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: this.apiKey,
        client_secret: this.apiSecret,
        code,
      }),
    });

    if (!res.ok) {
      throw new Error(`Shopify token exchange failed: ${res.status}`);
    }

    const data = (await res.json()) as {
      access_token: string;
      scope: string;
    };
    return { accessToken: data.access_token, scope: data.scope };
  }

  async pullProducts(
    accessToken: string,
    shopDomain: string
  ): Promise<ChannelProduct[]> {
    const shop = sanitizeShop(shopDomain);
    const products: ChannelProduct[] = [];
    let url: string | null = `https://${shop}/admin/api/${SHOPIFY_API_VERSION}/products.json?limit=250`;

    while (url) {
      const fetchUrl = url;
      const res: Response = await fetch(fetchUrl, {
        headers: { "X-Shopify-Access-Token": accessToken },
      });

      if (!res.ok)
        throw new Error(`Shopify products fetch failed: ${res.status}`);

      const data = (await res.json()) as { products: any[] };

      for (const p of data.products) {
        products.push({
          channelProductId: String(p.id),
          name: p.title,
          sku: p.variants?.[0]?.sku || "",
          price: parseFloat(p.variants?.[0]?.price || "0"),
          description: p.body_html || "",
          images: p.images?.map((img: any) => img.src) || [],
          variants: p.variants?.map((v: any) => ({
            channelVariantId: String(v.id),
            sku: v.sku || "",
            price: parseFloat(v.price || "0"),
            inventoryQuantity: v.inventory_quantity,
          })),
        });
      }

      // Handle pagination via Link header
      const linkHeader = res.headers.get("Link");
      url = null;
      if (linkHeader) {
        const nextMatch = linkHeader.match(/<([^>]+)>;\s*rel="next"/);
        if (nextMatch) url = nextMatch[1]!;
      }
    }

    return products;
  }

  async pullOrders(
    accessToken: string,
    shopDomain: string,
    sinceDate?: Date
  ): Promise<ChannelOrder[]> {
    const shop = sanitizeShop(shopDomain);
    const params = new URLSearchParams({ limit: "250", status: "any" });
    if (sinceDate) params.set("created_at_min", sinceDate.toISOString());

    const orders: ChannelOrder[] = [];
    let url: string | null = `https://${shop}/admin/api/${SHOPIFY_API_VERSION}/orders.json?${params}`;

    while (url) {
      const fetchUrl = url;
      const res: Response = await fetch(fetchUrl, {
        headers: { "X-Shopify-Access-Token": accessToken },
      });

      if (!res.ok)
        throw new Error(`Shopify orders fetch failed: ${res.status}`);

      const data = (await res.json()) as { orders: any[] };

      for (const o of data.orders) {
        const shipping = o.shipping_address;
        orders.push({
          channelOrderId: String(o.id),
          orderNumber: String(o.order_number),
          status: mapShopifyStatus(
            o.fulfillment_status,
            o.financial_status
          ),
          customerName:
            `${o.customer?.first_name || ""} ${o.customer?.last_name || ""}`.trim() ||
            "Guest",
          customerEmail: o.customer?.email || o.email,
          customerPhone: o.customer?.phone || shipping?.phone,
          shippingAddress: shipping
            ? {
                address:
                  `${shipping.address1 || ""} ${shipping.address2 || ""}`.trim(),
                city: shipping.city || "",
                state: shipping.province || "",
                pincode: shipping.zip || "",
                country: shipping.country_code || "IN",
              }
            : undefined,
          lineItems:
            o.line_items?.map((li: any) => ({
              channelItemId: String(li.id),
              name: li.name,
              sku: li.sku || "",
              quantity: li.quantity,
              unitPrice: parseFloat(li.price || "0"),
              totalPrice: parseFloat(li.price || "0") * li.quantity,
            })) || [],
          subtotal: parseFloat(o.subtotal_price || "0"),
          shippingCharge:
            o.shipping_lines?.reduce(
              (sum: number, sl: any) => sum + parseFloat(sl.price || "0"),
              0
            ) || 0,
          totalAmount: parseFloat(o.total_price || "0"),
          paymentStatus:
            o.financial_status === "paid" ? "paid" : "pending",
          paymentMethod: o.gateway || undefined,
          orderedAt: new Date(o.created_at),
        });
      }

      const linkHeader = res.headers.get("Link");
      url = null;
      if (linkHeader) {
        const nextMatch = linkHeader.match(/<([^>]+)>;\s*rel="next"/);
        if (nextMatch) url = nextMatch[1]!;
      }
    }

    return orders;
  }

  async pushInventory(
    accessToken: string,
    shopDomain: string,
    sku: string,
    quantity: number
  ): Promise<void> {
    const shop = sanitizeShop(shopDomain);

    // Search for variant by SKU to get inventory_item_id
    const searchRes = await fetch(
      `https://${shop}/admin/api/${SHOPIFY_API_VERSION}/variants.json?fields=id,sku,inventory_item_id&limit=250`,
      { headers: { "X-Shopify-Access-Token": accessToken } }
    );

    if (!searchRes.ok)
      throw new Error(`Shopify variant search failed: ${searchRes.status}`);

    const searchData = (await searchRes.json()) as { variants: any[] };
    const variant = searchData.variants.find((v: any) => v.sku === sku);

    if (!variant?.inventory_item_id) {
      throw new Error(`No Shopify variant found for SKU: ${sku}`);
    }

    // Get locations
    const locRes = await fetch(
      `https://${shop}/admin/api/${SHOPIFY_API_VERSION}/locations.json`,
      { headers: { "X-Shopify-Access-Token": accessToken } }
    );
    const locData = (await locRes.json()) as { locations: any[] };
    const locationId = locData.locations[0]?.id;

    if (!locationId) throw new Error("No Shopify location found");

    // Set inventory level
    const setRes = await fetch(
      `https://${shop}/admin/api/${SHOPIFY_API_VERSION}/inventory_levels/set.json`,
      {
        method: "POST",
        headers: {
          "X-Shopify-Access-Token": accessToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          location_id: locationId,
          inventory_item_id: variant.inventory_item_id,
          available: quantity,
        }),
      }
    );

    if (!setRes.ok) {
      throw new Error(
        `Shopify inventory update failed: ${setRes.status}`
      );
    }
  }

  async pushProduct(
    accessToken: string,
    shopDomain: string,
    product: any
  ): Promise<{ channelProductId: string }> {
    const shop = sanitizeShop(shopDomain);

    const shopifyProduct = {
      product: {
        title: product.name,
        body_html: product.description || "",
        vendor: product.brand || "",
        product_type: product.category || "",
        variants: product.variants?.length
          ? product.variants.map((v: any) => ({
              title: v.name,
              sku: v.sku,
              price: String(v.price),
              weight: product.weight || 0,
              weight_unit: "kg",
              inventory_management: "shopify",
            }))
          : [
              {
                sku: product.sku,
                price: String(product.price),
                weight: product.weight || 0,
                weight_unit: "kg",
                inventory_management: "shopify",
              },
            ],
        images: (product.images || [])
          .filter((img: string) => img.startsWith("http"))
          .map((src: string) => ({ src })),
      },
    };

    const res = await fetch(
      `https://${shop}/admin/api/${SHOPIFY_API_VERSION}/products.json`,
      {
        method: "POST",
        headers: {
          "X-Shopify-Access-Token": accessToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(shopifyProduct),
      }
    );

    if (!res.ok)
      throw new Error(`Shopify create product failed: ${res.status}`);
    const data = (await res.json()) as { product: { id: number } };
    return { channelProductId: String(data.product.id) };
  }

  async updateProduct(
    accessToken: string,
    shopDomain: string,
    channelProductId: string,
    updates: any
  ): Promise<void> {
    const shop = sanitizeShop(shopDomain);

    const shopifyUpdates: any = {};
    if (updates.name) shopifyUpdates.title = updates.name;
    if (updates.description) shopifyUpdates.body_html = updates.description;
    if (updates.images) {
      shopifyUpdates.images = updates.images
        .filter((img: string) => img.startsWith("http"))
        .map((src: string) => ({ src }));
    }

    const res = await fetch(
      `https://${shop}/admin/api/${SHOPIFY_API_VERSION}/products/${channelProductId}.json`,
      {
        method: "PUT",
        headers: {
          "X-Shopify-Access-Token": accessToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ product: shopifyUpdates }),
      }
    );

    if (!res.ok)
      throw new Error(`Shopify update product failed: ${res.status}`);
  }

  async deleteProduct(
    accessToken: string,
    shopDomain: string,
    channelProductId: string
  ): Promise<void> {
    const shop = sanitizeShop(shopDomain);

    const res = await fetch(
      `https://${shop}/admin/api/${SHOPIFY_API_VERSION}/products/${channelProductId}.json`,
      {
        method: "DELETE",
        headers: { "X-Shopify-Access-Token": accessToken },
      }
    );

    if (!res.ok)
      throw new Error(`Shopify delete product failed: ${res.status}`);
  }

  async pushOrderStatus(
    accessToken: string,
    shopDomain: string,
    channelOrderId: string,
    status: string,
    trackingNumber?: string,
    courierName?: string
  ): Promise<void> {
    const shop = sanitizeShop(shopDomain);

    if (status === "shipped" || status === "delivered") {
      // Create fulfillment
      const fulfillment = {
        fulfillment: {
          tracking_number: trackingNumber || "",
          tracking_company: courierName || "",
          notify_customer: true,
        },
      };

      const res = await fetch(
        `https://${shop}/admin/api/${SHOPIFY_API_VERSION}/orders/${channelOrderId}/fulfillments.json`,
        {
          method: "POST",
          headers: {
            "X-Shopify-Access-Token": accessToken,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(fulfillment),
        }
      );

      // 422 means already fulfilled — that's OK
      if (!res.ok && res.status !== 422) {
        throw new Error(`Shopify fulfillment failed: ${res.status}`);
      }
    } else if (status === "cancelled") {
      const res = await fetch(
        `https://${shop}/admin/api/${SHOPIFY_API_VERSION}/orders/${channelOrderId}/cancel.json`,
        {
          method: "POST",
          headers: {
            "X-Shopify-Access-Token": accessToken,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({}),
        }
      );

      if (!res.ok && res.status !== 422) {
        throw new Error(`Shopify cancel failed: ${res.status}`);
      }
    }
  }

  verifyWebhook(
    rawBody: string,
    signature: string,
    secret: string
  ): boolean {
    const hash = crypto
      .createHmac("sha256", secret)
      .update(rawBody, "utf8")
      .digest("base64");
    return crypto.timingSafeEqual(
      Buffer.from(hash),
      Buffer.from(signature)
    );
  }
}

export const shopifyAdapter = new ShopifyAdapter();
