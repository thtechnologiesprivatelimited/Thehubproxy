export interface ChannelProduct {
  channelProductId: string;
  name: string;
  sku: string;
  price: number;
  description?: string;
  images?: string[];
  variants?: Array<{
    channelVariantId: string;
    sku: string;
    price: number;
    inventoryQuantity?: number;
  }>;
}

export interface ChannelOrder {
  channelOrderId: string;
  orderNumber: string;
  status: string;
  customerName: string;
  customerEmail?: string;
  customerPhone?: string;
  shippingAddress?: {
    address: string;
    city: string;
    state: string;
    pincode: string;
    country: string;
  };
  lineItems: Array<{
    channelItemId: string;
    name: string;
    sku: string;
    quantity: number;
    unitPrice: number;
    totalPrice: number;
  }>;
  subtotal: number;
  shippingCharge: number;
  totalAmount: number;
  paymentStatus: string;
  paymentMethod?: string;
  orderedAt: Date;
}

/**
 * How a channel delivers orders.
 *
 * Polling and pushing are not interchangeable: Meesho pushes and does not
 * support polling at all, so a scheduler that calls pullOrders on every
 * connected channel wastes requests and finds nothing. Declaring the capability
 * lets the sync loop skip what it cannot ask.
 */
export interface ChannelCapabilities {
  /** The scheduler may call pullOrders. */
  polling: boolean;
  /** The channel delivers orders to a webhook. */
  webhooks: boolean;
}

export interface ChannelAdapter {
  readonly channelType: string;

  // Connection
  getAuthUrl(shopDomain: string, redirectUri: string): string;
  exchangeToken(
    code: string,
    shopDomain: string
  ): Promise<{ accessToken: string; scope: string }>;

  // Products
  pullProducts(
    accessToken: string,
    shopDomain: string
  ): Promise<ChannelProduct[]>;

  // Orders
  pullOrders(
    accessToken: string,
    shopDomain: string,
    sinceDate?: Date
  ): Promise<ChannelOrder[]>;

  // Inventory
  pushInventory(
    accessToken: string,
    shopDomain: string,
    sku: string,
    quantity: number
  ): Promise<void>;

  // PUSH methods (Sellvio → Channel)
  pushProduct(
    accessToken: string,
    shopDomain: string,
    product: {
      name: string;
      sku: string;
      price: number;
      description?: string;
      images?: string[];
      variants?: Array<{
        sku: string;
        price: number;
        name: string;
        attributes?: Record<string, string>;
      }>;
      category?: string;
      weight?: number;
    }
  ): Promise<{ channelProductId: string }>;

  updateProduct(
    accessToken: string,
    shopDomain: string,
    channelProductId: string,
    updates: Partial<{
      name: string;
      price: number;
      description: string;
      images: string[];
    }>
  ): Promise<void>;

  deleteProduct(
    accessToken: string,
    shopDomain: string,
    channelProductId: string
  ): Promise<void>;

  pushOrderStatus(
    accessToken: string,
    shopDomain: string,
    channelOrderId: string,
    status: string,
    trackingNumber?: string,
    courierName?: string
  ): Promise<void>;

  // Webhooks
  verifyWebhook(
    rawBody: string,
    signature: string,
    secret: string
  ): boolean;

  /**
   * How this channel delivers orders. Defaults to polling-only where a channel
   * does not say, which is what every existing adapter assumed.
   */
  readonly capabilities?: ChannelCapabilities;

  /**
   * Turn a webhook payload into an order.
   *
   * Returns null when the payload is not an order event — most marketplaces
   * send status changes, cancellations and returns down the same endpoint, and
   * those are handled as status events rather than new orders.
   */
  parseWebhookOrder?(
    rawBody: string,
    headers: Record<string, string>
  ): ChannelOrder | null;

  /**
   * A status change delivered by webhook, where the payload is about an order
   * that already exists.
   */
  parseWebhookStatus?(
    rawBody: string,
    headers: Record<string, string>
  ): { channelOrderId: string; status: string } | null;
}
