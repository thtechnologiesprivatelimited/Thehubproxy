export interface BecknContext {
  domain: string;
  country: string;
  city: string;
  action: string;
  core_version: string;
  bap_id: string; // Buyer app ID
  bap_uri: string; // Buyer app callback URI
  bpp_id: string; // Seller platform ID (us)
  bpp_uri: string; // Our URI
  transaction_id: string;
  message_id: string;
  timestamp: string;
  ttl?: string;
}

export interface BecknRequest {
  context: BecknContext;
  message: Record<string, any>;
}

export interface BecknResponse {
  context: BecknContext;
  message: Record<string, any>;
}

export interface BecknItem {
  id: string;
  descriptor: {
    name: string;
    short_desc?: string;
    long_desc?: string;
    images?: Array<{ url: string }>;
  };
  price: {
    currency: string;
    value: string;
    listed_value?: string;
  };
  category_id?: string;
  quantity: {
    available: { count: number };
    maximum?: { count: number };
  };
  tags?: Array<{
    code: string;
    list: Array<{ code: string; value: string }>;
  }>;
}

export interface BecknFulfillment {
  id: string;
  type: string; // "Delivery" | "Self-Pickup"
  tracking?: boolean;
  state?: { descriptor: { code: string } };
  start?: {
    location?: { gps: string; address: Record<string, any> };
    time?: { range: { start: string; end: string } };
  };
  end?: {
    location?: { gps: string; address: Record<string, any> };
    contact?: { phone: string; email?: string };
  };
}
