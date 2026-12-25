import type {
  ShippingAdapter,
  ShippingRate,
  ShipmentRequest,
  ShipmentResult,
  TrackingInfo,
} from "../_base/shipping-adapter";

const SHIPROCKET_BASE = "https://apiv2.shiprocket.in/v1/external";


/** Shape Shiprocket returns for an order (only the fields we use). */
type RawShiprocketOrder = {
  id: number | string;
  channel_order_id?: string | number;
  channel_name?: string;
  status?: string;
  customer_name?: string;
  customer_last_name?: string;
  customer_email?: string;
  customer_phone?: string | number;
  customer_address?: string;
  customer_city?: string;
  customer_state?: string;
  customer_pincode?: string | number;
  payment_method?: string;
  total?: string | number;
  created_at?: string;
  products?: Array<{ name?: string; sku?: string; quantity?: number | string; price?: number | string }>;
};

export type ShiprocketOrder = {
  shiprocketOrderId: string;
  channelOrderId: string;
  sourceChannel: string;
  orderNumber: string;
  status: string;
  customerName: string;
  customerEmail?: string;
  customerPhone?: string;
  address?: string;
  city?: string;
  state?: string;
  pincode?: string;
  total: number;
  isCod: boolean;
  orderedAt: Date;
  items: Array<{ name: string; sku: string; quantity: number; unitPrice: number }>;
};

export class ShiprocketAdapter implements ShippingAdapter {
  readonly name = "shiprocket";

  async authenticate(credentials: Record<string, string>): Promise<string> {
    const res: Response = await fetch(`${SHIPROCKET_BASE}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: credentials.email,
        password: credentials.password,
      }),
    });

    if (!res.ok) throw new Error(`Shiprocket auth failed: ${res.status}`);

    const data = (await res.json()) as { token: string };
    return data.token;
  }


  /**
   * Pull orders that already exist in the seller's Shiprocket account.
   *
   * Sellers connect their marketplaces to Shiprocket for shipping anyway, so
   * those orders land here regardless of channel. Reading them from Shiprocket
   * means a seller can run Sellvio without us holding Amazon or Flipkart
   * developer credentials, which take weeks of approval to obtain.
   *
   * Trade-off: this only sees orders the seller actually pushed into
   * Shiprocket, and it cannot write stock back to the marketplace.
   */
  async pullOrders(token: string, sinceDate?: Date): Promise<ShiprocketOrder[]> {
    const params = new URLSearchParams({ per_page: "100" });
    if (sinceDate) {
      params.set("from", sinceDate.toISOString().slice(0, 10));
    }

    const res: Response = await fetch(`${SHIPROCKET_BASE}/orders?${params}`, {
      headers: { Authorization: `Bearer ${token}` },
    });

    if (!res.ok) throw new Error(`Shiprocket order pull failed: ${res.status}`);

    const body = (await res.json()) as { data?: RawShiprocketOrder[] };
    return (body.data || []).map((o) => ({
      shiprocketOrderId: String(o.id),
      channelOrderId: String(o.channel_order_id || o.id),
      // Shiprocket reports which storefront the order came from
      sourceChannel: (o.channel_name || "manual").toLowerCase(),
      orderNumber: String(o.channel_order_id || o.id),
      status: String(o.status || "").toLowerCase(),
      customerName: [o.customer_name, o.customer_last_name].filter(Boolean).join(" ").trim(),
      customerEmail: o.customer_email || undefined,
      customerPhone: o.customer_phone ? String(o.customer_phone) : undefined,
      address: o.customer_address || undefined,
      city: o.customer_city || undefined,
      state: o.customer_state || undefined,
      pincode: o.customer_pincode ? String(o.customer_pincode) : undefined,
      total: Number(o.total || 0),
      isCod: String(o.payment_method || "").toLowerCase().includes("cod"),
      orderedAt: o.created_at ? new Date(o.created_at) : new Date(),
      items: (o.products || []).map((p) => ({
        name: p.name || "Item",
        sku: p.sku || "",
        quantity: Number(p.quantity || 1),
        unitPrice: Number(p.price || 0),
      })),
    }));
  }

  async getRates(
    token: string,
    pickupPincode: string,
    deliveryPincode: string,
    weight: number,
    codAmount?: number
  ): Promise<ShippingRate[]> {
    const params = new URLSearchParams({
      pickup_postcode: pickupPincode,
      delivery_postcode: deliveryPincode,
      weight: String(weight),
      cod: codAmount ? "1" : "0",
    });
    if (codAmount) params.set("declared_value", String(codAmount));

    const res: Response = await fetch(
      `${SHIPROCKET_BASE}/courier/serviceability/?${params}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );

    if (!res.ok)
      throw new Error(`Shiprocket rates fetch failed: ${res.status}`);

    const data = (await res.json()) as {
      data: {
        available_courier_companies: Array<{
          courier_company_id: number;
          courier_name: string;
          rate: number;
          estimated_delivery_days: number;
          cod_charges?: number;
          is_recommended?: number;
        }>;
      };
    };

    return (data.data?.available_courier_companies || []).map((c) => ({
      courierId: c.courier_company_id,
      courierName: c.courier_name,
      rate: c.rate,
      estimatedDays: c.estimated_delivery_days,
      codCharges: c.cod_charges,
      isRecommended: c.is_recommended === 1,
    }));
  }

  async createShipment(
    token: string,
    request: ShipmentRequest
  ): Promise<ShipmentResult> {
    // Step 1: Create order in Shiprocket
    const orderRes: Response = await fetch(
      `${SHIPROCKET_BASE}/orders/create/adhoc`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          order_id: request.orderNumber,
          order_date: new Date().toISOString().split("T")[0],
          pickup_location: request.pickupLocation || "Primary",
          billing_customer_name:
            request.customerName.split(" ")[0] || request.customerName,
          billing_last_name:
            request.customerName.split(" ").slice(1).join(" ") || "",
          billing_address: request.shippingAddress,
          billing_city: request.shippingCity,
          billing_pincode: request.shippingPincode,
          billing_state: request.shippingState,
          billing_country: request.shippingCountry,
          billing_email: request.customerEmail || "",
          billing_phone: request.customerPhone,
          shipping_is_billing: true,
          order_items: request.items.map((item) => ({
            name: item.name,
            sku: item.sku,
            units: item.quantity,
            selling_price: item.unitPrice,
          })),
          payment_method: request.paymentMethod === "cod" ? "COD" : "Prepaid",
          sub_total: request.subtotal,
          length: request.length,
          breadth: request.width,
          height: request.height,
          weight: request.weight,
        }),
      }
    );

    if (!orderRes.ok)
      throw new Error(
        `Shiprocket order creation failed: ${orderRes.status}`
      );

    const orderData = (await orderRes.json()) as {
      order_id: number;
      shipment_id: number;
      status: string;
    };

    // Step 2: Generate AWB (assign courier)
    const awbRes: Response = await fetch(
      `${SHIPROCKET_BASE}/courier/assign/awb`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          shipment_id: orderData.shipment_id,
        }),
      }
    );

    if (!awbRes.ok)
      throw new Error(`Shiprocket AWB generation failed: ${awbRes.status}`);

    const awbData = (await awbRes.json()) as {
      response: {
        data: {
          awb_code: string;
          courier_name: string;
          applied_weight: number;
        };
      };
    };

    return {
      shipmentId: String(orderData.shipment_id),
      awbNumber: awbData.response?.data?.awb_code || "",
      courierName: awbData.response?.data?.courier_name || "",
      trackingUrl: `https://shiprocket.co/tracking/${awbData.response?.data?.awb_code}`,
    };
  }

  async getLabel(token: string, shipmentId: string): Promise<string> {
    const res: Response = await fetch(
      `${SHIPROCKET_BASE}/courier/generate/label`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ shipment_id: [shipmentId] }),
      }
    );

    if (!res.ok)
      throw new Error(`Shiprocket label generation failed: ${res.status}`);

    const data = (await res.json()) as { label_url: string };
    return data.label_url || "";
  }

  async track(token: string, awbNumber: string): Promise<TrackingInfo> {
    const res: Response = await fetch(
      `${SHIPROCKET_BASE}/courier/track/awb/${awbNumber}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );

    if (!res.ok)
      throw new Error(`Shiprocket tracking failed: ${res.status}`);

    const data = (await res.json()) as {
      tracking_data: {
        track_status: number;
        shipment_status: number;
        shipment_track: Array<{
          current_status: string;
          courier_name: string;
          edd: string;
        }>;
        shipment_track_activities: Array<{
          status: string;
          activity: string;
          location: string;
          date: string;
        }>;
      };
    };

    const track = data.tracking_data;
    const mainTrack = track?.shipment_track?.[0];

    return {
      awbNumber,
      courierName: mainTrack?.courier_name || "",
      status: mainTrack?.current_status || "unknown",
      estimatedDelivery: mainTrack?.edd ? new Date(mainTrack.edd) : undefined,
      events: (track?.shipment_track_activities || []).map((a) => ({
        status: a.status,
        location: a.location,
        timestamp: new Date(a.date),
        description: a.activity,
      })),
    };
  }

  async cancelShipment(
    token: string,
    shipmentId: string
  ): Promise<boolean> {
    const res: Response = await fetch(
      `${SHIPROCKET_BASE}/orders/cancel/shipment/awbs`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ awbs: [shipmentId] }),
      }
    );

    return res.ok;
  }
}

export const shiprocketAdapter = new ShiprocketAdapter();
