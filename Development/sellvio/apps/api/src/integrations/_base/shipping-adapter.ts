export interface ShippingRate {
  courierId: number;
  courierName: string;
  rate: number;
  estimatedDays: number;
  codCharges?: number;
  isRecommended?: boolean;
}

export interface ShipmentRequest {
  orderId: string;
  orderNumber: string;
  customerName: string;
  customerPhone: string;
  customerEmail?: string;
  shippingAddress: string;
  shippingCity: string;
  shippingState: string;
  shippingPincode: string;
  shippingCountry: string;
  items: Array<{
    name: string;
    sku: string;
    quantity: number;
    unitPrice: number;
  }>;
  paymentMethod: "prepaid" | "cod";
  subtotal: number;
  weight: number; // in kg
  length: number; // in cm
  width: number;
  height: number;
  pickupLocation?: string; // Warehouse/pickup point name (defaults to "Primary")
}

export interface ShipmentResult {
  shipmentId: string;
  awbNumber: string;
  courierName: string;
  labelUrl?: string;
  manifestUrl?: string;
  estimatedDelivery?: Date;
  trackingUrl?: string;
}

export interface TrackingInfo {
  awbNumber: string;
  courierName: string;
  status: string;
  currentLocation?: string;
  estimatedDelivery?: Date;
  events: Array<{
    status: string;
    location: string;
    timestamp: Date;
    description: string;
  }>;
}

export interface ShippingAdapter {
  readonly name: string;

  // Auth
  authenticate(credentials: Record<string, string>): Promise<string>; // Returns token

  // Rates
  getRates(
    token: string,
    pickupPincode: string,
    deliveryPincode: string,
    weight: number,
    codAmount?: number
  ): Promise<ShippingRate[]>;

  // Shipment
  createShipment(
    token: string,
    request: ShipmentRequest
  ): Promise<ShipmentResult>;

  // Label
  getLabel(token: string, shipmentId: string): Promise<string>; // Returns URL

  // Tracking
  track(token: string, awbNumber: string): Promise<TrackingInfo>;

  // Cancel
  cancelShipment(token: string, shipmentId: string): Promise<boolean>;
}
