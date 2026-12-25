import type {
  ChannelAdapter,
  ChannelProduct,
  ChannelOrder,
} from "../_base/channel-adapter";

const MEESHO_API_BASE = "https://supplier.meesho.com/api";

function mapMeeshoStatus(status: string): string {
  const map: Record<string, string> = {
    PENDING: "pending",
    APPROVED: "confirmed",
    PACKED: "processing",
    READY_TO_SHIP: "ready_to_ship",
    SHIPPED: "shipped",
    DELIVERED: "delivered",
    CANCELLED: "cancelled",
    RTO: "rto",
    RETURNED: "returned",
  };
  return map[status?.toUpperCase()] || "pending";
}

export class MeeshoAdapter implements ChannelAdapter {
  readonly channelType = "meesho";

  /**
   * Meesho pushes orders and does not support polling, so the scheduler must
   * not call pullOrders on it — that is a request that can only ever come back
   * empty.
   */
  readonly capabilities = { polling: false, webhooks: true };

  /**
   * Turn a Meesho push into an order.
   *
   * ⚠️ Written against Meesho's documented shape, not a live payload — we have
   * no aggregator credentials yet. Field names are read defensively and several
   * aliases are accepted, because the one thing worse than not parsing is
   * parsing the wrong field and creating an order with a zero total.
   *
   * Returns null when the payload is not an order, which the caller treats as
   * "nothing to do" rather than an error.
   */
  parseWebhookOrder(rawBody: string): ChannelOrder | null {
    try {
      const body = JSON.parse(rawBody) as Record<string, any>;
      const o = body.order ?? body.data ?? body;

      const id =
        o.sub_order_no ?? o.suborder_id ?? o.order_id ?? o.orderId ?? o.id;
      if (!id) return null;

      const rawItems: any[] = o.items ?? o.order_items ?? o.line_items ?? [];
      // An order with no items would import as an empty shell that moves no
      // stock and carries no cost — the exact failure the Amazon adapter had.
      if (rawItems.length === 0) return null;

      const lineItems = rawItems.map((it) => {
        const qty = Number(it.quantity ?? it.qty ?? 1) || 1;
        const total = Number(
          it.total_price ?? it.amount ?? it.price ?? 0
        );
        return {
          channelItemId: String(it.item_id ?? it.id ?? ""),
          name: String(it.name ?? it.product_name ?? it.sku ?? "Item"),
          sku: String(it.sku ?? it.seller_sku ?? ""),
          quantity: qty,
          unitPrice: qty > 0 ? Math.round((total / qty) * 100) / 100 : total,
          totalPrice: total,
        };
      });

      const total = Number(
        o.total_amount ?? o.order_value ?? lineItems.reduce((t, l) => t + l.totalPrice, 0)
      );

      const address = o.shipping_address ?? o.customer_address ?? {};

      return {
        channelOrderId: String(id),
        orderNumber: String(o.order_no ?? id),
        status: String(o.status ?? o.order_status ?? "pending").toLowerCase(),
        customerName: String(
          o.customer_name ?? address.name ?? "Meesho Buyer"
        ),
        customerPhone: address.phone ?? o.customer_phone ?? undefined,
        shippingAddress: address.address_line1
          ? {
              address: [address.address_line1, address.address_line2]
                .filter(Boolean)
                .join(" "),
              city: String(address.city ?? ""),
              state: String(address.state ?? ""),
              pincode: String(address.pincode ?? address.zip ?? ""),
              country: "IN",
            }
          : undefined,
        lineItems,
        subtotal: total,
        shippingCharge: 0,
        totalAmount: total,
        paymentStatus: /cod|cash/i.test(String(o.payment_mode ?? "")) ? "cod" : "paid",
        paymentMethod: String(o.payment_mode ?? "prepaid"),
        orderedAt: o.order_date ? new Date(o.order_date) : new Date(),
        // Meesho labels its own parcels; recording the AWB is what stops
        // Sellvio booking a second shipment for the same box.
        trackingNumber: o.awb_number ?? o.tracking_number ?? undefined,
      } as ChannelOrder & { trackingNumber?: string };
    } catch {
      return null;
    }
  }

  /** A status change on an order Meesho has already sent. */
  parseWebhookStatus(
    rawBody: string
  ): { channelOrderId: string; status: string } | null {
    try {
      const body = JSON.parse(rawBody) as Record<string, any>;
      const o = body.order ?? body.data ?? body;
      const id = o.sub_order_no ?? o.suborder_id ?? o.order_id ?? o.id;
      const status = o.status ?? o.order_status ?? body.event;
      if (!id || !status) return null;
      // Only a status-shaped payload; anything carrying items is a new order.
      if (o.items ?? o.order_items ?? o.line_items) return null;
      return { channelOrderId: String(id), status: String(status) };
    } catch {
      return null;
    }
  }

  getAuthUrl(_sellerId: string, redirectUri: string): string {
    // Meesho uses API token from supplier dashboard — no OAuth
    return redirectUri + "?setup=meesho";
  }

  async exchangeToken(
    apiToken: string,
    _sellerId: string
  ): Promise<{ accessToken: string; scope: string }> {
    // Verify the token by making a test API call
    const res: Response = await fetch(
      `${MEESHO_API_BASE}/supplier/profile`,
      {
        headers: { Authorization: `Bearer ${apiToken}` },
      }
    );

    if (!res.ok)
      throw new Error(`Meesho token verification failed: ${res.status}`);

    return { accessToken: apiToken, scope: "supplier" };
  }

  async pullProducts(
    accessToken: string,
    _sellerId: string
  ): Promise<ChannelProduct[]> {
    const products: ChannelProduct[] = [];
    let page = 1;
    let hasMore = true;

    while (hasMore) {
      const res: Response = await fetch(
        `${MEESHO_API_BASE}/products?page=${page}&limit=100`,
        {
          headers: { Authorization: `Bearer ${accessToken}` },
        }
      );

      if (!res.ok)
        throw new Error(`Meesho products fetch failed: ${res.status}`);

      const data = (await res.json()) as {
        products: any[];
        hasMore?: boolean;
      };

      for (const p of data.products || []) {
        products.push({
          channelProductId: String(p.id || p.productId),
          name: p.name || p.title || "",
          sku: p.sku || p.supplierSku || "",
          price: p.supplierPrice || p.price || 0,
          description: p.description || "",
          images: p.images || (p.imageUrl ? [p.imageUrl] : []),
          variants: p.variants?.map((v: any) => ({
            channelVariantId: String(v.id || v.variantId),
            sku: v.sku || "",
            price: v.supplierPrice || v.price || 0,
            inventoryQuantity: v.inventory || v.stock || 0,
          })),
        });
      }

      hasMore = data.hasMore === true && (data.products?.length ?? 0) > 0;
      page++;
    }

    return products;
  }

  async pullOrders(
    accessToken: string,
    _sellerId: string,
    sinceDate?: Date
  ): Promise<ChannelOrder[]> {
    const orders: ChannelOrder[] = [];

    const params = new URLSearchParams({ page: "1", limit: "100" });
    if (sinceDate)
      params.set("from_date", sinceDate.toISOString().split("T")[0]!);

    const res: Response = await fetch(
      `${MEESHO_API_BASE}/orders?${params}`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      }
    );

    if (!res.ok)
      throw new Error(`Meesho orders fetch failed: ${res.status}`);

    const data = (await res.json()) as { orders: any[] };

    for (const o of data.orders || []) {
      const shipping = o.shippingAddress || o.deliveryAddress;
      orders.push({
        channelOrderId: String(o.orderId || o.subOrderId),
        orderNumber: String(o.orderId || o.subOrderId),
        status: mapMeeshoStatus(o.status || o.orderStatus),
        customerName: shipping?.name || "Meesho Buyer",
        customerPhone: shipping?.phone || shipping?.mobile,
        shippingAddress: shipping
          ? {
              address:
                `${shipping.line1 || shipping.address1 || ""} ${shipping.line2 || shipping.address2 || ""}`.trim(),
              city: shipping.city || "",
              state: shipping.state || "",
              pincode: shipping.pincode || shipping.pin || "",
              country: "IN",
            }
          : undefined,
        lineItems: (o.items || o.products || [o]).map((item: any) => ({
          channelItemId: String(item.subOrderId || item.id || ""),
          name: item.productName || item.name || "",
          sku: item.sku || item.supplierSku || "",
          quantity: item.quantity || 1,
          unitPrice: item.supplierPrice || item.price || 0,
          totalPrice:
            (item.supplierPrice || item.price || 0) *
            (item.quantity || 1),
        })),
        subtotal: o.supplierPrice || o.totalPrice || 0,
        shippingCharge: 0, // Meesho handles shipping
        totalAmount: o.supplierPrice || o.totalPrice || 0,
        paymentStatus: "paid", // Meesho always prepays suppliers
        paymentMethod: "prepaid",
        orderedAt: new Date(o.orderDate || o.createdAt || Date.now()),
      });
    }

    return orders;
  }

  async pushInventory(
    accessToken: string,
    _sellerId: string,
    sku: string,
    quantity: number
  ): Promise<void> {
    const res: Response = await fetch(
      `${MEESHO_API_BASE}/products/inventory/update`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          updates: [{ sku, inventory: quantity }],
        }),
      }
    );

    if (!res.ok)
      throw new Error(`Meesho inventory update failed: ${res.status}`);
  }

  async uploadImages(accessToken: string, images: string[]): Promise<string[]> {
    // Meesho requires images uploaded to their CDN
    const uploadedUrls: string[] = [];

    for (const imageUrl of images) {
      if (!imageUrl.startsWith("http")) continue; // Skip base64 images

      const res: Response = await fetch(
        "https://supplier-api.meesho.com/api/v1/products/images/upload",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ image_url: imageUrl }),
        }
      );

      if (res.ok) {
        const data = (await res.json()) as { cdn_url?: string };
        if (data.cdn_url) uploadedUrls.push(data.cdn_url);
      }
    }

    return uploadedUrls.length > 0 ? uploadedUrls : images;
  }

  async pushProduct(
    accessToken: string,
    _domain: string,
    product: any
  ): Promise<{ channelProductId: string }> {
    // Meesho Supplier API — catalog creation
    const catalogData = {
      product_name: product.name,
      category: product.category || "Others",
      sub_category: product.subcategory || "General",
      price: product.price,
      description: product.description || product.name,
      weight: product.weight || 0.5,
      length: 10,
      breadth: 10,
      height: 5,
      images: (product.images || []).filter((img: string) =>
        img.startsWith("http")
      ),
      variations: product.variants?.length
        ? product.variants.map((v: any) => ({
            sku: v.sku || product.sku,
            price: v.price || product.price,
            stock: 0,
            attributes: v.attributes || {},
          }))
        : [
            {
              sku: product.sku,
              price: product.price,
              stock: 0,
            },
          ],
    };

    const res: Response = await fetch(
      "https://supplier-api.meesho.com/api/v1/products/create",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(catalogData),
      }
    );

    if (!res.ok) {
      const error = await res.json().catch(() => ({}));
      throw new Error(
        `Meesho catalog create failed: ${res.status} — ${JSON.stringify(error)}`
      );
    }

    const data = (await res.json()) as {
      product_id?: string;
      catalog_id?: string;
    };
    // Meesho returns a product_id or catalog_id
    return {
      channelProductId: data.product_id || data.catalog_id || product.sku,
    };
  }

  async getCatalogStatus(
    accessToken: string,
    productId: string
  ): Promise<{
    status: "pending" | "approved" | "rejected";
    reason?: string;
  }> {
    const res: Response = await fetch(
      `https://supplier-api.meesho.com/api/v1/products/${productId}/status`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      }
    );

    if (!res.ok) return { status: "pending" };

    const data = (await res.json()) as {
      status?: string;
      rejection_reason?: string;
      reason?: string;
    };
    const statusMap: Record<string, "pending" | "approved" | "rejected"> = {
      PENDING: "pending",
      UNDER_REVIEW: "pending",
      APPROVED: "approved",
      ACTIVE: "approved",
      REJECTED: "rejected",
      INACTIVE: "rejected",
    };

    return {
      status: (data.status ? statusMap[data.status] : undefined) || "pending",
      reason: data.rejection_reason || data.reason,
    };
  }

  async updateProduct(
    accessToken: string,
    _domain: string,
    channelProductId: string,
    updates: any
  ): Promise<void> {
    const updateData: any = {};
    if (updates.name) updateData.product_name = updates.name;
    if (updates.price !== undefined) updateData.price = updates.price;
    if (updates.description) updateData.description = updates.description;

    if (Object.keys(updateData).length === 0) return;

    const res: Response = await fetch(
      `https://supplier-api.meesho.com/api/v1/products/${channelProductId}/update`,
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(updateData),
      }
    );

    if (!res.ok) throw new Error(`Meesho update failed: ${res.status}`);
  }

  async deleteProduct(): Promise<void> {
    // Not supported for Meesho
  }

  async pushOrderStatus(
    accessToken: string,
    _domain: string,
    channelOrderId: string,
    status: string
  ): Promise<void> {
    // Meesho supplier status update
    if (status !== "shipped" && status !== "cancelled") return;

    const res: Response = await fetch(
      `${MEESHO_API_BASE}/v1/orders/${channelOrderId}/status`,
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          status: status === "shipped" ? "SHIPPED" : "CANCELLED",
        }),
      }
    );

    if (!res.ok)
      throw new Error(
        `Meesho order status update failed: ${res.status}`
      );
  }

  verifyWebhook(
    rawBody: string,
    _signature: string,
    _secret: string
  ): boolean {
    // Meesho webhook verification
    try {
      JSON.parse(rawBody);
      return true;
    } catch {
      return false;
    }
  }
}

export const meeshoAdapter = new MeeshoAdapter();
