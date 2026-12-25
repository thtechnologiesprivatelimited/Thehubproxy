export const APP_NAME = "Sellvio";
export const APP_TAGLINE = "The smarter way to sell online";

export const PLANS = {
  trial: {
    name: "Trial",
    price: 0,
    orderLimit: 2000,
    users: 3,
    channels: 5,
    warehouses: 2,
  },
  starter: {
    name: "Starter",
    price: 999,
    orderLimit: 750,
    users: 3,
    channels: 5,
    warehouses: 2,
  },
  growth: {
    name: "Growth",
    price: 2499,
    orderLimit: 3000,
    users: 5,
    channels: 10,
    warehouses: 5,
  },
  professional: {
    name: "Professional",
    price: 4999,
    orderLimit: 7500,
    users: 10,
    channels: -1, // unlimited
    warehouses: 8,
  },
  scale: {
    name: "Scale",
    price: 7999,
    orderLimit: 15000,
    users: 15,
    channels: -1,
    warehouses: 15,
  },
  enterprise: {
    name: "Enterprise",
    price: -1, // custom
    orderLimit: -1,
    users: -1,
    channels: -1,
    warehouses: -1,
  },
} as const;

export const CHANNELS = {
  shopify: { name: "Shopify", color: "#96bf48" },
  amazon: { name: "Amazon", color: "#ff9900" },
  flipkart: { name: "Flipkart", color: "#2874f0" },
  meesho: { name: "Meesho", color: "#e4458b" },
  ondc: { name: "ONDC", color: "#1a73e8" },
  myntra: { name: "Myntra", color: "#ff3f6c" },
  ajio: { name: "AJIO", color: "#3e3e47" },
  nykaa: { name: "Nykaa", color: "#fc2779" },
  woocommerce: { name: "WooCommerce", color: "#96588a" },
  custom: { name: "Custom", color: "#6b7280" },
} as const;

export const ORDER_STATUSES = [
  "pending",
  "confirmed",
  "processing",
  "ready_to_ship",
  "shipped",
  "in_transit",
  "out_for_delivery",
  "delivered",
  "cancelled",
  "returned",
  "rto",
] as const;

export const GST_RATES = [0, 5, 12, 18, 28] as const;

export const INDIAN_STATES = [
  "Andhra Pradesh",
  "Arunachal Pradesh",
  "Assam",
  "Bihar",
  "Chhattisgarh",
  "Goa",
  "Gujarat",
  "Haryana",
  "Himachal Pradesh",
  "Jharkhand",
  "Karnataka",
  "Kerala",
  "Madhya Pradesh",
  "Maharashtra",
  "Manipur",
  "Meghalaya",
  "Mizoram",
  "Nagaland",
  "Odisha",
  "Punjab",
  "Rajasthan",
  "Sikkim",
  "Tamil Nadu",
  "Telangana",
  "Tripura",
  "Uttar Pradesh",
  "Uttarakhand",
  "West Bengal",
  "Delhi",
  "Jammu and Kashmir",
  "Ladakh",
  "Chandigarh",
  "Puducherry",
  "Lakshadweep",
  "Andaman and Nicobar Islands",
  "Dadra and Nagar Haveli and Daman and Diu",
] as const;
