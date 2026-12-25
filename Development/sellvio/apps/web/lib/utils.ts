import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatCurrency(amount: number): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(amount);
}

export function formatNumber(num: number): string {
  return new Intl.NumberFormat("en-IN").format(num);
}

/**
 * Public tracking page for a courier + AWB/tracking number.
 * Falls back to a web search when the courier is unknown.
 */
export function getTrackingUrl(
  courierName: string | null | undefined,
  trackingNumber: string
): string {
  const awb = encodeURIComponent(trackingNumber.trim());
  const courier = (courierName || "").toLowerCase();

  if (courier.includes("delhivery"))
    return `https://www.delhivery.com/track-v2/package/${awb}`;
  if (courier.includes("bluedart") || courier.includes("blue dart"))
    return `https://www.bluedart.com/trackdartresult?trackFor=0&trackNo=${awb}`;
  if (courier.includes("xpressbees"))
    return `https://www.xpressbees.com/shipment/tracking?awbNo=${awb}`;
  if (courier.includes("ecom"))
    return `https://ecomexpress.in/tracking/?awb_field=${awb}`;
  if (courier.includes("dtdc"))
    return `https://www.dtdc.in/trace.asp?strCnno=${awb}`;
  if (courier.includes("shadowfax"))
    return `https://tracker.shadowfax.in/#/track/${awb}`;
  if (courier.includes("ekart"))
    return `https://ekartlogistics.com/track/${awb}`;
  if (courier.includes("shiprocket"))
    return `https://www.shiprocket.in/shipment-tracking/${awb}`;

  return `https://www.google.com/search?q=${encodeURIComponent(`${courierName || ""} tracking ${trackingNumber}`.trim())}`;
}
