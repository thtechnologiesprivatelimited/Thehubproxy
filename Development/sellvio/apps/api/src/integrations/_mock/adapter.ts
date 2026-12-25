import type {
  ChannelAdapter,
  ChannelOrder,
  ChannelProduct,
} from "../_base/channel-adapter";

/**
 * Demo connector — imitates any marketplace without real credentials.
 *
 * A channel whose credentials contain the value "demo" (or `demo: "true"`)
 * is routed to this adapter instead of the real one. Every "Sync Orders"
 * generates a fresh batch of realistic orders, product pulls return a canned
 * catalog, and pushes (inventory, product, order status) succeed instantly
 * so sync logs and channel health look exactly like a live integration.
 */

export function isDemoCredentials(
  creds: Record<string, string> | null | undefined
): boolean {
  if (!creds) return false;
  if (creds.demo === "true") return true;
  return Object.values(creds).some((v) => String(v).toLowerCase() === "demo");
}

const CATALOG: ChannelProduct[] = [
  { channelProductId: "DEMO-P1", name: "Cotton Kurta Set (M, Navy)", sku: "DEMO-SKU-001", price: 1249 },
  { channelProductId: "DEMO-P2", name: "Steel Water Bottle 1L", sku: "DEMO-SKU-002", price: 499 },
  { channelProductId: "DEMO-P3", name: "Bluetooth Earbuds Pro", sku: "DEMO-SKU-003", price: 1799 },
  { channelProductId: "DEMO-P4", name: "Yoga Mat 6mm Anti-Slip", sku: "DEMO-SKU-004", price: 899 },
  { channelProductId: "DEMO-P5", name: "Organic Honey 500g", sku: "DEMO-SKU-005", price: 425 },
  { channelProductId: "DEMO-P6", name: "Ceramic Coffee Mug Set of 2", sku: "DEMO-SKU-006", price: 599 },
  { channelProductId: "DEMO-P7", name: "LED Desk Lamp Foldable", sku: "DEMO-SKU-007", price: 1099 },
  { channelProductId: "DEMO-P8", name: "Handloom Cotton Saree", sku: "DEMO-SKU-008", price: 1899 },
];

const CUSTOMERS = [
  { name: "Rohan Sharma", city: "Mumbai", state: "Maharashtra", pincode: "400013" },
  { name: "Priya Patel", city: "Ahmedabad", state: "Gujarat", pincode: "380015" },
  { name: "Amit Verma", city: "Delhi", state: "Delhi", pincode: "110019" },
  { name: "Sneha Iyer", city: "Chennai", state: "Tamil Nadu", pincode: "600041" },
  { name: "Vikas Gupta", city: "Lucknow", state: "Uttar Pradesh", pincode: "226010" },
  { name: "Kavya Reddy", city: "Hyderabad", state: "Telangana", pincode: "500081" },
  { name: "Arjun Nair", city: "Kochi", state: "Kerala", pincode: "682024" },
  { name: "Pooja Singh", city: "Jaipur", state: "Rajasthan", pincode: "302017" },
  { name: "Rahul Jain", city: "Indore", state: "Madhya Pradesh", pincode: "452010" },
  { name: "Ananya Das", city: "Kolkata", state: "West Bengal", pincode: "700091" },
];

function rand(max: number): number {
  return Math.floor(Math.random() * max);
}

export const mockAdapter: ChannelAdapter = {
  channelType: "demo",

  getAuthUrl(): string {
    return "about:blank";
  },

  async exchangeToken() {
    return { accessToken: "demo", scope: "demo" };
  },

  async pullProducts(): Promise<ChannelProduct[]> {
    return CATALOG;
  },

  async pullOrders(): Promise<ChannelOrder[]> {
    // 3-6 brand-new orders per sync; unique ids so every sync delivers fresh orders.
    const count = 3 + rand(4);
    const now = Date.now();
    const orders: ChannelOrder[] = [];

    for (let i = 0; i < count; i++) {
      const product = CATALOG[rand(CATALOG.length)]!;
      const customer = CUSTOMERS[rand(CUSTOMERS.length)]!;
      const quantity = 1 + rand(2);
      const subtotal = product.price * quantity;
      const shippingCharge = subtotal > 999 ? 0 : 49;
      const isCod = rand(2) === 0;
      const id = `${now.toString(36)}${rand(46656).toString(36).padStart(3, "0")}${i}`.toUpperCase();

      orders.push({
        channelOrderId: `DEMO-${id}`,
        orderNumber: id,
        status: rand(4) === 0 ? "confirmed" : "pending",
        customerName: customer.name,
        customerPhone: `9${String(100000000 + rand(899999999)).slice(0, 9)}`,
        customerEmail: `${customer.name.toLowerCase().replace(/ /g, ".")}@example.com`,
        shippingAddress: {
          address: `${100 + rand(899)}, ${customer.city} Residency, Sector ${1 + rand(20)}`,
          city: customer.city,
          state: customer.state,
          pincode: customer.pincode,
          country: "IN",
        },
        lineItems: [
          {
            channelItemId: `${id}-1`,
            name: product.name,
            sku: product.sku,
            quantity,
            unitPrice: product.price,
            totalPrice: subtotal,
          },
        ],
        subtotal,
        shippingCharge,
        totalAmount: subtotal + shippingCharge,
        paymentStatus: isCod ? "pending" : "paid",
        paymentMethod: isCod ? "Cash on Delivery (COD)" : "Prepaid",
        orderedAt: new Date(now - rand(6 * 60 * 60 * 1000)),
      });
    }

    return orders;
  },

  async pushInventory(): Promise<void> {
    // Demo marketplace accepts everything.
  },

  async pushProduct() {
    return { channelProductId: `DEMO-P${Date.now().toString(36).toUpperCase()}` };
  },

  async updateProduct(): Promise<void> {},

  async deleteProduct(): Promise<void> {},

  async pushOrderStatus(): Promise<void> {},

  verifyWebhook(): boolean {
    return true;
  },
};
