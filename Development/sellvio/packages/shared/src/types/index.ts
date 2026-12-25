export type Plan = "free" | "starter" | "growth" | "professional" | "enterprise";

export type ChannelType =
  | "shopify"
  | "amazon"
  | "flipkart"
  | "meesho"
  | "ondc"
  | "myntra"
  | "ajio"
  | "nykaa"
  | "woocommerce"
  | "custom";

export type OrderStatus =
  | "pending"
  | "confirmed"
  | "processing"
  | "ready_to_ship"
  | "shipped"
  | "in_transit"
  | "out_for_delivery"
  | "delivered"
  | "cancelled"
  | "returned"
  | "rto";

export type PaymentStatus =
  | "pending"
  | "paid"
  | "cod"
  | "partially_paid"
  | "refunded"
  | "failed";

export type UserRole = "owner" | "admin" | "manager" | "staff" | "packer";

export interface DashboardStats {
  totalOrders: number;
  pendingOrders: number;
  totalRevenue: number;
  averageOrderValue: number;
  activeChannels: number;
  lowStockProducts: number;
  todayOrders: number;
  todayRevenue: number;
}

export interface PaginatedResponse<T> {
  data: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}
