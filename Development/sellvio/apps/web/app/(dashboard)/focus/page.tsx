"use client";

import { useState, useEffect, useCallback } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Package } from "lucide-react";
import { showToast } from "@/lib/toast";
import { getApiUrl } from "@/lib/api";

const API_URL = getApiUrl();

type Order = {
  id: string;
  orderNumber: string;
  channel: string;
  status: string;
  customerName: string;
  customerPhone: string | null;
  customerCity?: string;
  customerAddress?: string;
  customerState?: string;
  customerPincode?: string;
  productName?: string;
  productImage?: string;
  totalAmount: string;
  itemAmount?: string;
  shippingAmount?: string;
  taxAmount?: string;
  paymentStatus: string;
  paymentMethod: string | null;
  isCod: boolean;
  quantity?: number;
  sku?: string;
  weight?: string;
  stock?: number;
  slaHours?: number;
  orderedAt: string;
  previousOrders?: number;
  previousReturns?: number;
};

type Courier = {
  id: string;
  name: string;
  price: number;
  days: number;
  successRate: number;
  recommended?: boolean;
};

const channelColors: Record<string, string> = {
  shopify: "#96bf48",
  amazon: "#ff9900",
  flipkart: "#2874f0",
  meesho: "#e91e63",
  ondc: "#1a73e8",
  manual: "#9ca3af",
};

// No more mock couriers — rates fetched from Shiprocket via API

function formatINR(amount: string | number): string {
  const num = typeof amount === "string" ? parseFloat(amount) : amount;
  if (isNaN(num)) return "\u20B90";
  return "\u20B9" + num.toLocaleString("en-IN");
}

function getUrgencyInfo(slaHours?: number, orderedAt?: string) {
  if (!slaHours || !orderedAt) {
    return { level: "safe" as const, title: "No SLA pressure", sub: "", time: "--:--:--" };
  }

  const ordered = new Date(orderedAt).getTime();
  const deadline = ordered + slaHours * 60 * 60 * 1000;
  const remaining = deadline - Date.now();
  const hoursLeft = remaining / (1000 * 60 * 60);

  const hours = Math.max(0, Math.floor(remaining / (1000 * 60 * 60)));
  const mins = Math.max(0, Math.floor((remaining % (1000 * 60 * 60)) / (1000 * 60)));
  const secs = Math.max(0, Math.floor((remaining % (1000 * 60)) / 1000));
  const time = `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;

  if (hoursLeft <= 0) {
    return { level: "danger" as const, title: "SLA breached!", sub: "Listing may be penalized", time: "00:00:00" };
  }
  if (hoursLeft < 1) {
    return { level: "danger" as const, title: `Dispatch within ${mins} minutes`, sub: "Urgent \u2014 listing may be paused", time };
  }
  if (hoursLeft < 4) {
    return { level: "warn" as const, title: `Dispatch within ${hours}h ${mins}m`, sub: "Marketplace will pause your listing", time };
  }
  return { level: "safe" as const, title: `${hours}h ${mins}m remaining`, sub: "Plenty of time", time };
}

const urgencyStyles = {
  safe: {
    bg: "bg-[#052e16]",
    border: "border-[#14532d]",
    dotBg: "bg-[#4ade80]",
    titleColor: "text-[#4ade80]",
    timeColor: "text-[#4ade80]",
    pulse: false,
  },
  warn: {
    bg: "bg-[#1c1a00]",
    border: "border-[#422006]",
    dotBg: "bg-[#fbbf24]",
    titleColor: "text-[#fbbf24]",
    timeColor: "text-[#fbbf24]",
    pulse: true,
  },
  danger: {
    bg: "bg-[#1f0000]",
    border: "border-[#450a0a]",
    dotBg: "bg-[#f87171]",
    titleColor: "text-[#f87171]",
    timeColor: "text-[#f87171]",
    pulse: true,
  },
};

export default function FocusModePage() {
  const router = useRouter();
  const [orders, setOrders] = useState<Order[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);
  const [selectedCourier, setSelectedCourier] = useState("");
  const [processedCount, setProcessedCount] = useState(0);
  const [, setUrgencyTick] = useState(0);
  const [weight, setWeight] = useState(0.5);
  const [couriers, setCouriers] = useState<Courier[]>([]);
  const [couriersLoading, setCouriersLoading] = useState(false);
  const [couriersError, setCouriersError] = useState("");

  // Fetch pending orders
  useEffect(() => {
    const params = new URLSearchParams();
    params.set(
      "input",
      JSON.stringify({ json: { status: "pending", page: 1, pageSize: 50 } })
    );

    fetch(`${API_URL}/api/trpc/orders.list?${params}`, { credentials: "include" })
      .then((r) => r.json())
      .then((d) => {
        const items = d.result?.data?.json?.orders || d.result?.data?.json?.items || [];
        setOrders(items);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, []);

  // Urgency countdown timer
  useEffect(() => {
    const timer = setInterval(() => setUrgencyTick((t) => t + 1), 1000);
    return () => clearInterval(timer);
  }, []);

  const currentOrder = orders[currentIndex];

  // Set weight from product weight when order changes
  useEffect(() => {
    if (currentOrder?.weight) {
      const parsed = parseFloat(currentOrder.weight);
      if (!isNaN(parsed) && parsed > 0) setWeight(parsed);
      else setWeight(0.5);
    } else {
      setWeight(0.5);
    }
    setCouriers([]);
    setCouriersError("");
    setSelectedCourier("");
  }, [currentIndex, currentOrder?.id]);

  // Fetch courier rates from Shiprocket
  const fetchCourierRates = useCallback(async () => {
    if (!currentOrder?.customerPincode) {
      setCouriersError("Delivery pincode missing on this order.");
      return;
    }
    setCouriersLoading(true);
    setCouriersError("");
    setCouriers([]);
    try {
      const params = new URLSearchParams();
      params.set("input", JSON.stringify({
        json: {
          pickupPincode: "110001", // TODO: use warehouse pincode from settings
          deliveryPincode: currentOrder.customerPincode,
          weight,
          codAmount: currentOrder.isCod ? parseFloat(currentOrder.totalAmount) || 0 : undefined,
        },
      }));
      const res = await fetch(`${API_URL}/api/trpc/shipping.getRates?${params}`, { credentials: "include" });
      const d = await res.json();
      const rates = d.result?.data?.json;
      if (Array.isArray(rates) && rates.length > 0) {
        const mapped: Courier[] = rates.map((r: any, i: number) => ({
          id: r.courier_company_id?.toString() || `courier-${i}`,
          name: r.courier_name || r.name || `Courier ${i + 1}`,
          price: r.rate || r.freight_charge || r.price || 0,
          days: r.estimated_delivery_days || r.etd_days || r.days || 3,
          successRate: r.rating ? Math.round(r.rating * 20) : 90,
          recommended: i === 0,
        }));
        setCouriers(mapped);
        setSelectedCourier(mapped[0]?.id || "");
      } else {
        setCouriersError("No couriers available for this route.");
      }
    } catch {
      showToast("Failed to fetch courier rates", "error");
      setCouriersError("Could not fetch rates. Enter weight and try again.");
    } finally {
      setCouriersLoading(false);
    }
  }, [currentOrder?.customerPincode, currentOrder?.isCod, currentOrder?.totalAmount, weight]);

  // Auto-fetch rates when order loads (if pincode available)
  useEffect(() => {
    if (currentOrder?.customerPincode) {
      fetchCourierRates();
    }
  }, [currentOrder?.id, currentOrder?.customerPincode]);
  const totalOrders = orders.length;
  const remainingOrders = totalOrders - currentIndex;
  const progressPct = totalOrders > 0 ? ((currentIndex) / totalOrders) * 100 : 0;

  const goNext = useCallback(() => {
    if (currentIndex < totalOrders - 1) {
      setCurrentIndex((i) => i + 1);
      setSelectedCourier("");
    } else {
      // All done
      router.push("/orders");
    }
  }, [currentIndex, totalOrders, router]);

  const handleAccept = useCallback(async () => {
    if (!currentOrder || actionLoading) return;
    setActionLoading(true);
    try {
      await fetch(`${API_URL}/api/trpc/orders.updateStatus`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ id: currentOrder.id, status: "confirmed" }),
      });
      setProcessedCount((c) => c + 1);
      goNext();
    } catch {
      showToast("Failed to accept order", "error");
    } finally {
      setActionLoading(false);
    }
  }, [currentOrder, actionLoading, goNext]);

  const handlePrint = useCallback(() => {
    alert("Label sent to printer (placeholder \u2014 Shiprocket label integration coming soon)");
  }, []);

  const handleShip = useCallback(async () => {
    if (!currentOrder || actionLoading) return;
    setActionLoading(true);
    try {
      await fetch(`${API_URL}/api/trpc/orders.updateStatus`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ id: currentOrder.id, status: "ready_to_ship" }),
      });
      setProcessedCount((c) => c + 1);
      goNext();
    } catch {
      showToast("Failed to ship order", "error");
    } finally {
      setActionLoading(false);
    }
  }, [currentOrder, actionLoading, goNext]);

  const handleSkip = useCallback(() => {
    goNext();
  }, [goNext]);

  const handleExit = useCallback(() => {
    router.push("/orders");
  }, [router]);

  // Keyboard shortcuts
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // Don't fire if user is typing in an input
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;

      switch (e.key) {
        case "a":
        case "A":
          e.preventDefault();
          handleAccept();
          break;
        case "p":
        case "P":
          e.preventDefault();
          handlePrint();
          break;
        case "s":
        case "S":
          e.preventDefault();
          handleShip();
          break;
        case "ArrowRight":
          e.preventDefault();
          handleSkip();
          break;
        case "Escape":
          e.preventDefault();
          handleExit();
          break;
      }
    };

    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [handleAccept, handlePrint, handleShip, handleSkip, handleExit]);

  // Loading state
  if (loading) {
    return (
      <div className="fixed inset-0 z-[100] flex items-center justify-center" style={{ background: "#09090b" }}>
        <Loader2 className="h-6 w-6 animate-spin" style={{ color: "#818cf8" }} />
      </div>
    );
  }

  // No pending orders
  if (totalOrders === 0) {
    return (
      <div className="fixed inset-0 z-[100] flex flex-col items-center justify-center gap-4" style={{ background: "#09090b", color: "#fafafa" }}>
        <Package className="h-12 w-12" style={{ color: "#444" }} />
        <div className="text-lg font-semibold">No pending orders</div>
        <div className="text-sm" style={{ color: "#666" }}>All caught up! Check back later.</div>
        <button
          onClick={handleExit}
          className="mt-4 rounded-lg px-6 py-2.5 text-sm font-semibold transition-all duration-150"
          style={{ background: "#4f46e5", color: "#fafafa" }}
        >
          Back to Orders
        </button>
      </div>
    );
  }

  // All processed
  if (!currentOrder) {
    return (
      <div className="fixed inset-0 z-[100] flex flex-col items-center justify-center gap-4" style={{ background: "#09090b", color: "#fafafa" }}>
        <div className="text-3xl">&#10003;</div>
        <div className="text-lg font-semibold">All done!</div>
        <div className="text-sm" style={{ color: "#666" }}>
          Processed {processedCount} order{processedCount !== 1 ? "s" : ""}
        </div>
        <button
          onClick={handleExit}
          className="mt-4 rounded-lg px-6 py-2.5 text-sm font-semibold transition-all duration-150"
          style={{ background: "#4f46e5", color: "#fafafa" }}
        >
          Back to Orders
        </button>
      </div>
    );
  }

  const urgency = getUrgencyInfo(currentOrder.slaHours, currentOrder.orderedAt);
  const uStyles = urgencyStyles[urgency.level];
  const selectedCourierData: Courier = couriers.find((c) => c.id === selectedCourier) || { id: "", name: "No courier", price: 0, days: 0, successRate: 0 };

  return (
    <div
      className="fixed inset-0 z-[100] flex flex-col animate-in fade-in duration-200"
      style={{ background: "#09090b", color: "#fafafa" }}
    >
      {/* ===== Top Bar ===== */}
      <div
        className="flex shrink-0 items-center gap-3 px-5 py-2"
        style={{ background: "#111", borderBottom: "1px solid #222" }}
      >
        {/* Left: progress */}
        <div className="flex flex-1 items-center gap-2.5">
          <span className="text-sm">&#9889;</span>
          <span
            className="text-lg font-extrabold tabular-nums"
            style={{ color: "#818cf8", letterSpacing: "-1px" }}
          >
            {currentIndex + 1}
            <span className="mx-0.5 font-normal" style={{ opacity: 0.3 }}>/</span>
            {totalOrders}
          </span>
          <div className="w-[120px]">
            <div className="h-[3px] overflow-hidden rounded-full" style={{ background: "#222" }}>
              <div
                className="h-full rounded-full transition-all duration-400"
                style={{
                  width: `${progressPct}%`,
                  background: "linear-gradient(90deg, #818cf8, #6366f1)",
                }}
              />
            </div>
          </div>
          <span className="text-[11px] font-medium" style={{ color: "#4ade80" }}>
            &#10003; {processedCount} done &middot; {remainingOrders} left
          </span>
        </div>

        {/* Right: exit */}
        <button
          onClick={handleExit}
          className="flex items-center gap-1 rounded-[5px] px-2.5 py-1 text-[11px] font-medium transition-colors duration-150 hover:text-[#fafafa]"
          style={{ border: "1px solid #333", background: "transparent", color: "#666" }}
        >
          Exit
          <kbd
            className="ml-1 rounded-[3px] px-1 py-px text-[10px]"
            style={{ background: "#222", border: "1px solid #333", fontFamily: "inherit" }}
          >
            Esc
          </kbd>
        </button>
      </div>

      {/* ===== Body: Two Columns ===== */}
      <div className="grid flex-1 overflow-hidden max-md:grid-cols-1 md:grid-cols-[1fr_360px]">
        {/* LEFT: Order Info */}
        <div
          className="overflow-y-auto px-8 py-7 max-md:px-4 max-md:py-4"
          style={{ borderRight: "1px solid #1a1a1e" }}
        >
          {/* Urgency Bar */}
          <div
            className={`mb-4 flex items-center gap-2 rounded-lg px-4 py-2 ${uStyles.bg} border ${uStyles.border}`}
          >
            <div
              className={`h-2 w-2 shrink-0 rounded-full ${uStyles.dotBg} ${uStyles.pulse ? "animate-pulse" : ""}`}
            />
            <div className="flex-1">
              <div className={`text-[13px] font-semibold ${uStyles.titleColor}`}>{urgency.title}</div>
              <div className="mt-px text-[11px]" style={{ color: "#666" }}>{urgency.sub}</div>
            </div>
            <div
              className={`text-lg font-bold tabular-nums ${uStyles.timeColor}`}
              style={{ fontFamily: "'SF Mono', ui-monospace, monospace", letterSpacing: "1px" }}
            >
              {urgency.time}
            </div>
          </div>

          {/* Source: channel + order# + COD */}
          <div className="mb-2 flex items-center gap-1.5 text-xs" style={{ color: "#aaa" }}>
            <span
              className="inline-block h-2 w-2 rounded-full"
              style={{ background: channelColors[currentOrder.channel] || "#9ca3af" }}
            />
            <span className="font-semibold capitalize">{currentOrder.channel}</span>
            <span style={{ color: "#333" }}>&middot;</span>
            <span style={{ color: "#555" }}>#{currentOrder.orderNumber}</span>
            {currentOrder.isCod && (
              <>
                <span style={{ color: "#333" }}>&middot;</span>
                <span
                  className="rounded px-1.5 py-px text-[10px] font-medium"
                  style={{ background: "#1c1a00", color: "#fbbf24", border: "1px solid #422006" }}
                >
                  COD {formatINR(currentOrder.totalAmount)}
                </span>
              </>
            )}
          </div>

          {/* Product with image */}
          <div className="mb-4 flex items-center gap-4">
            <div
              className="h-[72px] w-[72px] shrink-0 overflow-hidden rounded-lg"
              style={{ background: "#1a1a1f", border: "1px solid #222" }}
            >
              {currentOrder.productImage ? (
                <img
                  src={currentOrder.productImage}
                  alt=""
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center">
                  <Package className="h-6 w-6" style={{ color: "#333" }} />
                </div>
              )}
            </div>
            <div
              className="text-[28px] font-bold leading-tight max-md:text-xl"
              style={{ color: "#fafafa", letterSpacing: "-0.3px" }}
            >
              {currentOrder.productName || "Unnamed Product"}
            </div>
          </div>

          {/* Info pills */}
          <div className="mb-5 flex flex-wrap gap-1.5">
            <div
              className="flex items-center gap-1.5 rounded-md px-2.5 py-1.5"
              style={{ background: "#151518", border: "1px solid #222" }}
            >
              <span className="text-[10px] font-medium uppercase tracking-wide" style={{ color: "#555" }}>
                Qty
              </span>
              <span className="text-[13px] font-semibold" style={{ color: "#ddd" }}>
                {currentOrder.quantity || 1}
              </span>
            </div>
            {currentOrder.sku && (
              <div
                className="flex items-center gap-1.5 rounded-md px-2.5 py-1.5"
                style={{ background: "#151518", border: "1px solid #222" }}
              >
                <span className="text-[10px] font-medium uppercase tracking-wide" style={{ color: "#555" }}>
                  SKU
                </span>
                <span className="font-mono text-[13px] font-semibold" style={{ color: "#ddd" }}>
                  {currentOrder.sku}
                </span>
              </div>
            )}
            {currentOrder.weight && (
              <div
                className="flex items-center gap-1.5 rounded-md px-2.5 py-1.5"
                style={{ background: "#151518", border: "1px solid #222" }}
              >
                <span className="text-[10px] font-medium uppercase tracking-wide" style={{ color: "#555" }}>
                  Weight
                </span>
                <span className="text-[13px] font-semibold" style={{ color: "#ddd" }}>
                  {currentOrder.weight}
                </span>
              </div>
            )}
            {currentOrder.stock !== undefined && (
              <div
                className="flex items-center gap-1.5 rounded-md px-2.5 py-1.5"
                style={{ background: "#151518", border: "1px solid #222" }}
              >
                <span className="text-[10px] font-medium uppercase tracking-wide" style={{ color: "#555" }}>
                  Stock
                </span>
                <span
                  className="text-[13px] font-semibold"
                  style={{ color: (currentOrder.stock ?? 0) > 5 ? "#4ade80" : "#f87171" }}
                >
                  {currentOrder.stock} left
                </span>
              </div>
            )}
          </div>

          {/* Ship to */}
          <div
            className="mb-2 text-[10px] font-medium uppercase tracking-wider"
            style={{ color: "#444" }}
          >
            Ship to
          </div>
          <div
            className="mb-3 rounded-lg p-3"
            style={{ background: "#111", border: "1px solid #1e1e22" }}
          >
            <div className="flex items-start justify-between">
              <div>
                <div className="text-sm font-semibold" style={{ color: "#fafafa" }}>
                  {currentOrder.customerName}
                </div>
                {currentOrder.customerAddress && (
                  <div className="mt-0.5 text-xs leading-relaxed" style={{ color: "#777" }}>
                    {currentOrder.customerAddress}
                  </div>
                )}
                <div className="text-xs" style={{ color: "#777" }}>
                  {[currentOrder.customerCity, currentOrder.customerState, currentOrder.customerPincode]
                    .filter(Boolean)
                    .join(", ")}
                </div>
              </div>
              {currentOrder.customerPhone && (
                <div
                  className="shrink-0 rounded px-2 py-1 font-mono text-xs whitespace-nowrap"
                  style={{ color: "#555", background: "#151518", border: "1px solid #1e1e22" }}
                >
                  {currentOrder.customerPhone}
                </div>
              )}
            </div>
          </div>

          {/* Order history hint */}
          <div className="mb-4 flex items-center gap-1.5 text-[11px]" style={{ color: "#555" }}>
            <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-[#4ade80]" />
            <span>
              {currentOrder.previousOrders !== undefined
                ? `${currentOrder.previousOrders > 0 ? "Repeat" : "New"} customer \u00B7 ${currentOrder.previousOrders} previous order${currentOrder.previousOrders !== 1 ? "s" : ""} \u00B7 ${currentOrder.previousReturns || 0} return${(currentOrder.previousReturns || 0) !== 1 ? "s" : ""}`
                : "Customer history unavailable"}
            </span>
          </div>
        </div>

        {/* RIGHT: Actions + Shipping */}
        <div
          className="overflow-y-auto px-6 py-5 max-md:px-4 max-md:py-4 max-md:border-t max-md:border-[#1a1a1e]"
          style={{ background: "#0c0c0f" }}
        >
          {/* Amount card */}
          <div
            className="mb-4 rounded-lg p-3.5 text-center"
            style={{ background: "#111", border: "1px solid #1e1e22" }}
          >
            <div className="text-[10px] font-medium uppercase tracking-wider" style={{ color: "#555" }}>
              Order Total
            </div>
            <div
              className="my-1 text-4xl font-extrabold tabular-nums"
              style={{ color: "#fafafa", letterSpacing: "-1px" }}
            >
              {formatINR(currentOrder.totalAmount)}
            </div>
            <div className="flex items-center justify-center gap-1 text-[11px]" style={{ color: "#555" }}>
              {currentOrder.itemAmount && (
                <span>Item {formatINR(currentOrder.itemAmount)}</span>
              )}
              {currentOrder.shippingAmount && (
                <>
                  <span style={{ color: "#333" }}>&middot;</span>
                  <span>Shipping {formatINR(currentOrder.shippingAmount)}</span>
                </>
              )}
              {currentOrder.taxAmount && (
                <>
                  <span style={{ color: "#333" }}>&middot;</span>
                  <span>GST {formatINR(currentOrder.taxAmount)}</span>
                </>
              )}
            </div>
          </div>

          {/* Weight Input */}
          <div
            className="mb-2 text-[10px] font-medium uppercase tracking-wider"
            style={{ color: "#444" }}
          >
            Package Weight (kg)
          </div>
          <div className="mb-4 flex items-center gap-2">
            <input
              type="number"
              min="0.1"
              max="50"
              step="0.1"
              value={weight}
              onChange={(e) => setWeight(parseFloat(e.target.value) || 0.5)}
              className="h-9 w-24 rounded-lg px-3 text-[13px] font-semibold tabular-nums outline-none"
              style={{ background: "#111", border: "1px solid #1e1e22", color: "#fafafa" }}
            />
            <span className="text-[11px]" style={{ color: "#555" }}>kg</span>
            <button
              onClick={fetchCourierRates}
              disabled={couriersLoading}
              className="ml-auto rounded-lg px-3 py-2 text-[11px] font-semibold transition-all duration-100 hover:brightness-110 disabled:opacity-50"
              style={{ background: "#1e1b4b", color: "#818cf8", border: "1px solid #312e81" }}
            >
              {couriersLoading ? "Fetching..." : "Refresh Rates"}
            </button>
          </div>

          {/* Select Courier */}
          <div
            className="mb-2 text-[10px] font-medium uppercase tracking-wider"
            style={{ color: "#444" }}
          >
            Select Courier
          </div>
          <div className="mb-4 flex flex-col gap-1">
            {couriersLoading && (
              <div className="flex items-center justify-center gap-2 rounded-lg px-3 py-4" style={{ background: "#111", border: "1px solid #1e1e22" }}>
                <Loader2 className="h-4 w-4 animate-spin" style={{ color: "#818cf8" }} />
                <span className="text-[12px]" style={{ color: "#666" }}>Fetching courier rates...</span>
              </div>
            )}
            {couriersError && !couriersLoading && (
              <div className="rounded-lg px-3 py-3 text-[12px]" style={{ background: "#1f0000", border: "1px solid #450a0a", color: "#f87171" }}>
                {couriersError}
              </div>
            )}
            {!couriersLoading && !couriersError && couriers.length === 0 && (
              <div className="rounded-lg px-3 py-3 text-[12px]" style={{ background: "#111", border: "1px solid #1e1e22", color: "#555" }}>
                Enter weight and click &quot;Refresh Rates&quot; to fetch couriers.
              </div>
            )}
            {couriers.map((courier) => {
              const isSelected = selectedCourier === courier.id;
              return (
                <label
                  key={courier.id}
                  className="flex cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2.5 transition-all duration-100"
                  style={{
                    background: isSelected ? "#0f0d2e" : "#111",
                    border: `1px solid ${isSelected ? "#4f46e5" : "#1e1e22"}`,
                  }}
                  onMouseEnter={(e) => {
                    if (!isSelected) (e.currentTarget as HTMLElement).style.borderColor = "#333";
                  }}
                  onMouseLeave={(e) => {
                    if (!isSelected) (e.currentTarget as HTMLElement).style.borderColor = "#1e1e22";
                  }}
                >
                  <input
                    type="radio"
                    name="courier"
                    value={courier.id}
                    checked={isSelected}
                    onChange={() => setSelectedCourier(courier.id)}
                    className="h-3.5 w-3.5 shrink-0 accent-[#818cf8]"
                  />
                  <div className="flex-1">
                    <div className="text-[13px] font-semibold" style={{ color: "#eee" }}>
                      {courier.name}
                      {courier.recommended && (
                        <span
                          className="ml-1 rounded-[3px] px-1.5 py-px text-[10px] font-medium"
                          style={{ background: "#1e1b4b", color: "#818cf8" }}
                        >
                          Recommended
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 text-[11px]" style={{ color: "#666" }}>
                      {formatINR(courier.price)} &middot; {courier.days} day{courier.days !== 1 ? "s" : ""} &middot; {courier.successRate}% success rate
                    </div>
                  </div>
                  <div className="text-sm font-bold tabular-nums" style={{ color: "#fafafa" }}>
                    {formatINR(courier.price)}
                  </div>
                </label>
              );
            })}
          </div>

          {/* Actions */}
          <div
            className="mb-2 text-[10px] font-medium uppercase tracking-wider"
            style={{ color: "#444" }}
          >
            Actions
          </div>
          <div className="flex flex-col gap-1.5">
            {/* Accept & Process */}
            <button
              onClick={handleAccept}
              disabled={actionLoading}
              className="flex w-full items-center rounded-lg px-3.5 py-3 text-left text-[13px] font-semibold transition-all duration-100 hover:brightness-110 active:translate-y-0 disabled:opacity-50"
              style={{ background: "#059669", color: "#fafafa" }}
            >
              <div className="flex flex-1 flex-col">
                <span>Accept &amp; Process</span>
                <span className="mt-0.5 text-[10px] font-normal opacity-60">
                  Reserve inventory &middot; Notify customer
                </span>
              </div>
              <kbd
                className="shrink-0 rounded px-1.5 py-0.5 text-[10px]"
                style={{
                  background: "rgba(255,255,255,0.1)",
                  border: "1px solid rgba(255,255,255,0.15)",
                  color: "rgba(255,255,255,0.6)",
                  fontFamily: "inherit",
                }}
              >
                A
              </kbd>
            </button>

            {/* Print Label */}
            <button
              onClick={handlePrint}
              disabled={actionLoading}
              className="flex w-full items-center rounded-lg px-3.5 py-3 text-left text-[13px] font-semibold transition-all duration-100 hover:brightness-110 active:translate-y-0 disabled:opacity-50"
              style={{ background: "#4f46e5", color: "#fafafa" }}
            >
              <div className="flex flex-1 flex-col">
                <span>Print Label</span>
                <span className="mt-0.5 text-[10px] font-normal opacity-60">
                  4x6 thermal &middot; {selectedCourierData.name} format
                </span>
              </div>
              <kbd
                className="shrink-0 rounded px-1.5 py-0.5 text-[10px]"
                style={{
                  background: "rgba(255,255,255,0.1)",
                  border: "1px solid rgba(255,255,255,0.15)",
                  color: "rgba(255,255,255,0.6)",
                  fontFamily: "inherit",
                }}
              >
                P
              </kbd>
            </button>

            {/* Book Shipping */}
            <button
              onClick={handleShip}
              disabled={actionLoading}
              className="flex w-full items-center rounded-lg px-3.5 py-3 text-left text-[13px] font-semibold transition-all duration-100 hover:brightness-110 active:translate-y-0 disabled:opacity-50"
              style={{ background: "#2563eb", color: "#fafafa" }}
            >
              <div className="flex flex-1 flex-col">
                <span>Book Shipping</span>
                <span className="mt-0.5 text-[10px] font-normal opacity-60">
                  {selectedCourierData.name} &middot; {formatINR(selectedCourierData.price)} &middot; Pickup tomorrow
                </span>
              </div>
              <kbd
                className="shrink-0 rounded px-1.5 py-0.5 text-[10px]"
                style={{
                  background: "rgba(255,255,255,0.1)",
                  border: "1px solid rgba(255,255,255,0.15)",
                  color: "rgba(255,255,255,0.6)",
                  fontFamily: "inherit",
                }}
              >
                S
              </kbd>
            </button>

            {/* Skip */}
            <button
              onClick={handleSkip}
              disabled={actionLoading}
              className="flex w-full items-center rounded-lg px-3.5 py-3 text-left text-[13px] font-semibold transition-all duration-100 hover:brightness-110 active:translate-y-0 disabled:opacity-50"
              style={{ background: "#1a1a1e", color: "#777", border: "1px solid #2a2a2e" }}
            >
              <div className="flex flex-1 flex-col">
                <span>Skip</span>
                <span className="mt-0.5 text-[10px] font-normal opacity-60">
                  Come back to this later
                </span>
              </div>
              <kbd
                className="shrink-0 rounded px-1.5 py-0.5 text-[10px]"
                style={{
                  background: "rgba(255,255,255,0.1)",
                  border: "1px solid rgba(255,255,255,0.15)",
                  color: "rgba(255,255,255,0.6)",
                  fontFamily: "inherit",
                }}
              >
                &rarr;
              </kbd>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
