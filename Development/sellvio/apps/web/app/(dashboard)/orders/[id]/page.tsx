"use client";

import { useState, useEffect, useCallback } from "react";
import { useParams, useRouter } from "next/navigation";
import { apiCall } from "@/lib/api";
import {
  ArrowLeft,
  Package,
  Truck,
  FileText,
  MessageCircle,
  Download,
  Printer,
  Loader2,
  ChevronDown,
  RotateCcw,
  XCircle,
  Clock,
  CheckCircle2,
  Circle,
  AlertTriangle,
  ExternalLink,
  Link2,
} from "lucide-react";
import { formatCurrency, getTrackingUrl } from "@/lib/utils";
import { generateInvoiceHTML } from "@/lib/invoice-print";
import { showToast } from "@/lib/toast";
import { usePermissions } from "@/lib/permissions";
import { PackingCapture } from "@/components/packing-capture";

// --- Types ---

type StatusEvent = {
  id: string;
  status: string;
  normalized: string | null;
  source: string;
  sourceRef: string | null;
  occurredAt: string;
  recordedAt: string;
};

type StatusConflict = {
  kind: string;
  detail: string;
  since: string | null;
};

type OrderItem = {
  id: string;
  name: string;
  sku: string;
  quantity: number;
  unitPrice: string;
  totalPrice: string;
  gstRate: string | null;
  hsnCode: string | null;
  productId: string | null;
};

type Shipment = {
  id: string;
  aggregator: string;
  courierName: string | null;
  trackingNumber: string | null;
  awbNumber: string | null;
  labelUrl: string | null;
  manifestUrl: string | null;
  status: string;
  shippingCost: string | null;
  estimatedDelivery: string | null;
  deliveredAt: string | null;
} | null;

type Invoice = {
  id: string;
  invoiceNumber: string;
  invoiceDate: string;
  totalAmount: string;
  pdfUrl: string | null;
} | null;

type ReturnRecord = {
  id: string;
  reason: string;
  reasonDetail: string | null;
  status: string;
  refundAmount: string | null;
  trackingNumber: string | null;
} | null;

type Payment = {
  id: string;
  channel: string;
  expectedAmount: string;
  receivedAmount: string | null;
  discrepancy: string | null;
  commissionCharged: string | null;
  netPayable: string | null;
  status: string;
  settledAt: string | null;
} | null;

type Order = {
  id: string;
  orderNumber: string;
  channel: string;
  status: string;
  customerName: string;
  customerPhone: string | null;
  customerEmail: string | null;
  shippingAddress: string | null;
  shippingCity: string | null;
  shippingState: string | null;
  shippingPincode: string | null;
  shippingCountry: string | null;
  subtotal: string;
  discount: string;
  shippingCharge: string;
  gstAmount: string;
  totalAmount: string;
  paymentStatus: string;
  paymentMethod: string | null;
  isCod: boolean;
  codAmount: string | null;
  trackingNumber: string | null;
  courierName: string | null;
  labelUrl: string | null;
  invoiceNumber: string | null;
  slaDeadline: string | null;
  notes: string | null;
  orderedAt: string;
  confirmedAt: string | null;
  shippedAt: string | null;
  deliveredAt: string | null;
  cancelledAt: string | null;
  items: OrderItem[];
  shipment: Shipment;
  invoice: Invoice;
  return: ReturnRecord;
  payment: Payment;
};

const channelDotColors: Record<string, string> = {
  shopify: "#96bf48",
  amazon: "#ff9900",
  flipkart: "#2874f0",
  meesho: "#e91e63",
  ondc: "#1a73e8",
  manual: "#9ca3af",
};

const statusOptions = [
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

function getStatusLabel(s: string): string {
  const map: Record<string, string> = {
    pending: "Pending",
    confirmed: "Confirmed",
    processing: "Processing",
    ready_to_ship: "Ready to Ship",
    shipped: "Shipped",
    in_transit: "In Transit",
    out_for_delivery: "Out for Delivery",
    delivered: "Delivered",
    cancelled: "Cancelled",
    returned: "Returned",
    rto: "RTO",
  };
  return map[s] || s;
}

function getStatusColor(s: string): string {
  switch (s) {
    case "pending":
      return "bg-[#dbeafe] text-[#1e40af]";
    case "confirmed":
    case "processing":
    case "ready_to_ship":
      return "bg-[#e0e7ff] text-[#3730a3]";
    case "shipped":
    case "in_transit":
    case "out_for_delivery":
      return "bg-[#d1fae5] text-[#065f46]";
    case "delivered":
      return "bg-[#f0fdf4] text-[#15803d]";
    case "cancelled":
    case "returned":
    case "rto":
      return "bg-[#fef2f2] text-[#991b1b]";
    default:
      return "bg-[#f3f4f6] text-[#6b7280]";
  }
}

function formatDate(dateStr: string | null | undefined): string {
  if (!dateStr) return "--";
  const d = new Date(dateStr);
  return d.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function getSlaCountdown(deadline: string | null, status: string): { text: string; urgent: boolean } | null {
  if (!deadline) return null;
  const terminalStatuses = ["delivered", "cancelled", "returned", "rto"];
  if (terminalStatuses.includes(status)) return null;

  const now = new Date().getTime();
  const sla = new Date(deadline).getTime();
  const diff = sla - now;

  if (diff <= 0) {
    return { text: "SLA Breached", urgent: true };
  }

  const hours = Math.floor(diff / (1000 * 60 * 60));
  const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));

  if (hours > 0) {
    return { text: `${hours}h ${minutes}m left`, urgent: hours <= 3 };
  }
  return { text: `${minutes}m left`, urgent: true };
}

export default function OrderDetailPage() {
  const params = useParams();
  const router = useRouter();
  const orderId = params.id as string;

  const [order, setOrder] = useState<Order | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [selectedStatus, setSelectedStatus] = useState("");
  const [showStatusDropdown, setShowStatusDropdown] = useState(false);

  // Close the status menu on any click outside it
  useEffect(() => {
    if (!showStatusDropdown) return;
    const close = (e: MouseEvent) => {
      if (!(e.target as HTMLElement)?.closest?.("[data-dropdown]")) setShowStatusDropdown(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [showStatusDropdown]);
  const [sendingNotify, setSendingNotify] = useState(false);
  const { role, hasPermission } = usePermissions();
  const [packing, setPacking] = useState(false);
  // The API already strips these fields for a packer; hiding the cards stops
  // the page rendering a column of empty dashes.
  const isPacker = role === "packer";
  const [statusEvents, setStatusEvents] = useState<StatusEvent[]>([]);
  const [conflicts, setConflicts] = useState<StatusConflict[]>([]);

  const fetchStatusHistory = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      params.set("input", JSON.stringify({ orderId }));
      const data = await apiCall<{
        events: StatusEvent[];
        conflicts: StatusConflict[];
      }>(`orders.statusHistory?${params}`);
      setStatusEvents(data?.events ?? []);
      setConflicts(data?.conflicts ?? []);
    } catch {
      // The timeline is supplementary; the page still works without it.
    }
  }, [orderId]);

  const fetchOrder = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      const params = new URLSearchParams();
      params.set("input", JSON.stringify({ id: orderId }));
      const data = await apiCall(`orders.getById?${params}`);
      if (data?.json) {
        setOrder(data.json);
        setSelectedStatus(data.json.status);
      } else {
        setError(true);
      }
    } catch {
      showToast("Failed to load order", "error");
      setError(true);
    }
    setLoading(false);
  }, [orderId]);

  useEffect(() => {
    fetchOrder();
    void fetchStatusHistory();
  }, [fetchOrder, fetchStatusHistory]);

  const updateStatus = async () => {
    if (!selectedStatus || selectedStatus === order?.status) return;
    setUpdating(true);
    try {
      await apiCall("orders.updateStatus", {
        method: "POST",
        body: JSON.stringify({ id: orderId, status: selectedStatus }),
      });
      await fetchOrder();
      void fetchStatusHistory();
    } catch {
      showToast("Failed to update order status", "error");
    }
    setUpdating(false);
  };

  const [bookingShipment, setBookingShipment] = useState(false);
  const markPacked = async () => {
    if (packing) return;
    setPacking(true);
    try {
      await apiCall("orders.markPacked", {
        method: "POST",
        body: JSON.stringify({ orderId }),
      });
      showToast("Marked as packed", "success");
      await fetchOrder();
      void fetchStatusHistory();
    } catch {
      showToast("Could not mark this order packed", "error");
    } finally {
      setPacking(false);
    }
  };

  const bookShipping = async () => {
    setBookingShipment(true);
    try {
      await apiCall("shipping.book", {
        method: "POST",
        body: JSON.stringify({ orderId }),
      });
      showToast("Shipment booked", "success");
      await fetchOrder();
    } catch (err) {
      showToast(
        err instanceof Error && /shiprocket|credential/i.test(err.message)
          ? "Connect Shiprocket in Channels to book shipping"
          : "Failed to book shipment",
        "error"
      );
    }
    setBookingShipment(false);
  };

  const [generatingInvoice, setGeneratingInvoice] = useState(false);
  const generateInvoice = async () => {
    setGeneratingInvoice(true);
    try {
      await apiCall("invoices.generate", {
        method: "POST",
        body: JSON.stringify({ orderId }),
      });
      showToast("Invoice generated", "success");
      await fetchOrder();
    } catch {
      showToast("Failed to generate invoice", "error");
    }
    setGeneratingInvoice(false);
  };

  const printInvoice = async () => {
    try {
      await apiCall("invoices.generate", {
        method: "POST",
        body: JSON.stringify({ orderId }),
      });
      const params = new URLSearchParams();
      params.set("input", JSON.stringify({ orderId }));
      const data = await apiCall(`invoices.getByOrder?${params}`);
      const invoice = data?.json || data;
      if (!invoice) return;
      const printWindow = window.open("", "_blank");
      if (!printWindow) return;
      printWindow.document.write(generateInvoiceHTML(invoice));
      printWindow.document.close();
      printWindow.print();
    } catch {
      showToast("Failed to print invoice", "error");
    }
  };

  const sendWhatsApp = async () => {
    if (!order) return;
    setSendingNotify(true);
    try {
      const typeMap: Record<string, string> = {
        shipped: "shipped",
        in_transit: "shipped",
        out_for_delivery: "shipped",
        delivered: "delivered",
        returned: "return",
        rto: "return",
      };
      await apiCall("notifications.sendOrderNotification", {
        method: "POST",
        body: JSON.stringify({
          json: { orderId: order.id, type: typeMap[order.status] || "confirmation" },
        }),
      });
    } catch {
      showToast("Failed to send notification", "error");
    }
    setSendingNotify(false);
  };

  // Loading state
  if (loading) {
    return (
      <div className="flex items-center justify-center py-32">
        <Loader2 className="h-5 w-5 animate-spin text-text4" />
      </div>
    );
  }

  // Error state
  if (error || !order) {
    return (
      <div className="flex flex-col items-center justify-center py-32 text-center">
        <AlertTriangle className="h-8 w-8 text-text4" />
        <p className="mt-4 text-[13px] font-semibold text-foreground">Order not found</p>
        <p className="mt-1 text-[11px] text-text4">This order doesn&apos;t exist or you don&apos;t have access.</p>
        <button
          onClick={() => router.push("/orders")}
          className="mt-4 rounded-md bg-primary px-4 py-2 text-[12px] font-semibold text-primary-foreground hover:opacity-90"
        >
          Back to Orders
        </button>
      </div>
    );
  }

  const channelColor = channelDotColors[order.channel] || "#9ca3af";
  const channelName = order.channel.charAt(0).toUpperCase() + order.channel.slice(1);
  const sla = getSlaCountdown(order.slaDeadline, order.status);

  // Build timeline events
  const timelineEvents: Array<{ label: string; time: string | null; detail?: string; active: boolean }> = [
    { label: "Order Placed", time: order.orderedAt, active: true },
    { label: "Confirmed", time: order.confirmedAt, active: !!order.confirmedAt },
  ];

  if (order.shippedAt) {
    const shipDetail = [
      order.courierName && `Courier: ${order.courierName}`,
      order.trackingNumber && `AWB: ${order.trackingNumber}`,
    ].filter(Boolean).join(", ");
    timelineEvents.push({ label: "Shipped", time: order.shippedAt, detail: shipDetail || undefined, active: true });
  } else {
    timelineEvents.push({ label: "Shipped", time: null, active: false });
  }

  if (order.deliveredAt) {
    timelineEvents.push({ label: "Delivered", time: order.deliveredAt, active: true });
  } else if (order.cancelledAt) {
    timelineEvents.push({ label: "Cancelled", time: order.cancelledAt, active: true });
  } else {
    timelineEvents.push({ label: "Delivered", time: null, active: false });
  }

  return (
    <div className="pb-8">
      {/* Header */}
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <button
            onClick={() => router.push("/orders")}
            className="flex h-8 w-8 items-center justify-center rounded-md border border-border2 hover:bg-background"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-[18px] font-bold leading-[1.2] tracking-[-0.01em]" style={{ fontVariantNumeric: "tabular-nums" }}>
                #{order.orderNumber}
              </h1>
              <span className="inline-flex items-center gap-1 rounded-full border border-border2 px-2 py-0.5 text-[10px] font-medium text-text3">
                <span className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: channelColor }} />
                {channelName}
              </span>
              <span className={`inline-block rounded px-2 py-0.5 text-[10px] font-semibold ${getStatusColor(order.status)}`}>
                {getStatusLabel(order.status)}
              </span>
              {sla && (
                <span className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-semibold ${sla.urgent ? "bg-[#fef9c3] text-[#854d0e]" : "bg-[#dcfce7] text-[#166534]"}`}>
                  <Clock className="h-3 w-3" />
                  {sla.text}
                </span>
              )}
            </div>
            <p className="mt-0.5 text-[11px] text-text4">
              Placed on {formatDate(order.orderedAt)}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative" data-dropdown>
            <button
              onClick={() => setShowStatusDropdown(!showStatusDropdown)}
              className="flex h-8 items-center gap-1 rounded-md border border-border2 bg-card px-3 text-[11px] font-semibold text-text2 hover:bg-background"
            >
              Update Status
              <ChevronDown className="h-3 w-3" />
            </button>
            {showStatusDropdown && (
              <div className="absolute right-0 top-full z-10 mt-1 w-48 rounded-lg border border-border bg-card py-1 shadow-lg">
                {statusOptions.map((s) => (
                  <button
                    key={s}
                    onClick={() => {
                      setSelectedStatus(s);
                      setShowStatusDropdown(false);
                    }}
                    className={`block w-full px-3 py-1.5 text-left text-[11px] transition-colors hover:bg-background ${selectedStatus === s ? "font-semibold text-primary" : "text-text2"}`}
                  >
                    {getStatusLabel(s)}
                  </button>
                ))}
              </div>
            )}
          </div>
          {selectedStatus !== order.status && (
            <button
              onClick={updateStatus}
              disabled={updating}
              className="flex h-8 items-center gap-1 rounded-md bg-primary px-3 text-[11px] font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              {updating ? <Loader2 className="h-3 w-3 animate-spin" /> : "Apply"}
            </button>
          )}
          {order.invoice?.pdfUrl && (
            <a
              href={order.invoice.pdfUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex h-8 items-center gap-1 rounded-md border border-border2 bg-card px-3 text-[11px] font-semibold text-text2 hover:bg-background"
            >
              <Printer className="h-3 w-3" />
              Print Invoice
            </a>
          )}
          {order.labelUrl && (
            <a
              href={order.labelUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex h-8 items-center gap-1 rounded-md border border-border2 bg-card px-3 text-[11px] font-semibold text-text2 hover:bg-background"
            >
              <Download className="h-3 w-3" />
              Label
            </a>
          )}
          {order.customerPhone && (
            <button
              onClick={sendWhatsApp}
              disabled={sendingNotify}
              className="flex h-8 items-center gap-1 rounded-md border border-[#25d366] px-3 text-[11px] font-semibold text-[#25d366] hover:bg-[#25d366]/10 disabled:opacity-50"
            >
              {sendingNotify ? <Loader2 className="h-3 w-3 animate-spin" /> : <MessageCircle className="h-3 w-3" />}
              WhatsApp
            </button>
          )}
        </div>
      </div>

      {/* Main content: 2-column layout */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Left column (2/3) */}
        <div className="flex flex-col gap-6 lg:col-span-2">
          {/* Timeline Card */}
          <div className="rounded-lg border border-border bg-card p-4">
            <h3 className="mb-4 text-[13px] font-semibold text-foreground">Order Timeline</h3>
            <div className="relative ml-2">
              {timelineEvents.map((event, i) => {
                const isLast = i === timelineEvents.length - 1;
                return (
                  <div key={event.label} className="relative flex gap-3 pb-4">
                    {/* Vertical line */}
                    {!isLast && (
                      <div className="absolute left-[7px] top-5 h-full w-px bg-border" />
                    )}
                    {/* Dot */}
                    <div className="relative z-10 flex-shrink-0">
                      {event.active ? (
                        <CheckCircle2 className="h-4 w-4 text-primary" />
                      ) : (
                        <Circle className="h-4 w-4 text-text4" />
                      )}
                    </div>
                    {/* Content */}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className={`text-[12px] font-semibold ${event.active ? "text-foreground" : "text-text4"}`}>
                          {event.label}
                        </span>
                        {event.time && (
                          <span className="text-[10px] text-text4" style={{ fontVariantNumeric: "tabular-nums" }}>
                            {formatDate(event.time)}
                          </span>
                        )}
                      </div>
                      {event.detail && (
                        <p className="mt-0.5 text-[10px] text-text4">{event.detail}</p>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {conflicts.length > 0 && (
              <div className="mt-2 space-y-2">
                {conflicts.map((c) => (
                  <div
                    key={c.kind}
                    className="flex gap-2 rounded-md border border-amber-500/30 bg-amber-500/5 p-3"
                  >
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                    <div>
                      <p className="text-[12px] font-semibold text-amber-700 dark:text-amber-500">
                        {c.kind === "courier_return_unconfirmed"
                          ? "Return never confirmed"
                          : c.kind === "delivered_then_returned"
                            ? "Delivered, then returned"
                            : "Sources disagree"}
                      </p>
                      <p className="mt-0.5 text-[11px] text-amber-700/90 dark:text-amber-500/90">
                        {c.detail}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {statusEvents.length > 0 && (
              <div className="mt-4 border-t border-border pt-4">
                <p className="mb-3 text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                  Reported by
                </p>
                <div className="space-y-2">
                  {statusEvents.map((e) => (
                    <div
                      key={e.id}
                      className="flex items-baseline justify-between gap-3"
                    >
                      <span className="flex min-w-0 items-baseline gap-2">
                        <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] uppercase tracking-[0.05em] text-text4">
                          {e.source}
                        </span>
                        <span className="truncate text-[12px] text-foreground">
                          {e.status}
                        </span>
                      </span>
                      <span
                        className="shrink-0 text-[10px] text-text4"
                        style={{ fontVariantNumeric: "tabular-nums" }}
                      >
                        {new Date(e.occurredAt).toLocaleString("en-IN", {
                          day: "2-digit",
                          month: "short",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </span>
                    </div>
                  ))}
                </div>
                <p className="mt-3 text-[10px] text-text4">
                  Who claimed what, and when we heard it. Kept as evidence for
                  disputes.
                </p>
              </div>
            )}
          </div>

          {hasPermission("orders.pack") &&
            order.status !== "ready_to_ship" &&
            order.status !== "shipped" &&
            order.status !== "delivered" && (
              <button
                onClick={markPacked}
                disabled={packing}
                className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-primary text-[13px] font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {packing ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-4 w-4" />
                )}
                Mark as packed
              </button>
            )}

          <PackingCapture
            orderId={orderId}
            riskLevel={(order as { riskLevel?: string | null }).riskLevel}
          />

          {/* Items Card */}
          <div className="rounded-lg border border-border bg-card p-4">
            <h3 className="mb-4 text-[13px] font-semibold text-foreground">Items</h3>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse">
                <thead>
                  <tr>
                    <th className="border-b border-border pb-2 text-left text-[10px] font-medium uppercase tracking-[0.05em] text-text4">Product</th>
                    <th className="border-b border-border pb-2 text-left text-[10px] font-medium uppercase tracking-[0.05em] text-text4">SKU</th>
                    <th className="border-b border-border pb-2 text-right text-[10px] font-medium uppercase tracking-[0.05em] text-text4">Qty</th>
                    <th className="border-b border-border pb-2 text-right text-[10px] font-medium uppercase tracking-[0.05em] text-text4">Unit Price</th>
                    <th className="border-b border-border pb-2 text-right text-[10px] font-medium uppercase tracking-[0.05em] text-text4">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {order.items.map((item) => (
                    <tr key={item.id}>
                      <td className="border-b border-[#f7f7f7] py-2.5 text-[12px] font-medium text-foreground">{item.name}</td>
                      <td className="border-b border-[#f7f7f7] py-2.5 text-[11px] text-text4">{item.sku}</td>
                      <td className="border-b border-[#f7f7f7] py-2.5 text-right text-[12px] font-medium" style={{ fontVariantNumeric: "tabular-nums" }}>{item.quantity}</td>
                      <td className="border-b border-[#f7f7f7] py-2.5 text-right text-[12px]" style={{ fontVariantNumeric: "tabular-nums" }}>{formatCurrency(Number(item.unitPrice))}</td>
                      <td className="border-b border-[#f7f7f7] py-2.5 text-right text-[12px] font-semibold" style={{ fontVariantNumeric: "tabular-nums" }}>{formatCurrency(Number(item.totalPrice))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Totals */}
            <div className="mt-4 flex flex-col items-end gap-1 border-t border-border pt-3">
              <div className="flex w-48 justify-between text-[11px]">
                <span className="text-text4">Subtotal</span>
                <span className="font-medium" style={{ fontVariantNumeric: "tabular-nums" }}>{formatCurrency(Number(order.subtotal))}</span>
              </div>
              {Number(order.shippingCharge) > 0 && (
                <div className="flex w-48 justify-between text-[11px]">
                  <span className="text-text4">Shipping</span>
                  <span style={{ fontVariantNumeric: "tabular-nums" }}>{formatCurrency(Number(order.shippingCharge))}</span>
                </div>
              )}
              {Number(order.gstAmount) > 0 && (
                <div className="flex w-48 justify-between text-[11px]">
                  <span className="text-text4">GST</span>
                  <span style={{ fontVariantNumeric: "tabular-nums" }}>{formatCurrency(Number(order.gstAmount))}</span>
                </div>
              )}
              {Number(order.discount) > 0 && (
                <div className="flex w-48 justify-between text-[11px]">
                  <span className="text-text4">Discount</span>
                  <span className="text-[#059669]" style={{ fontVariantNumeric: "tabular-nums" }}>-{formatCurrency(Number(order.discount))}</span>
                </div>
              )}
              <div className="flex w-48 justify-between border-t border-border pt-1 text-[13px]">
                <span className="font-semibold">Total</span>
                <span className="font-bold" style={{ fontVariantNumeric: "tabular-nums" }}>{formatCurrency(Number(order.totalAmount))}</span>
              </div>
            </div>
          </div>

          {!isPacker && (<>
          {/* Customer Card */}
          <div className="rounded-lg border border-border bg-card p-4">
            <h3 className="mb-3 text-[13px] font-semibold text-foreground">Customer</h3>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <p className="text-[12px] font-semibold text-foreground">{order.customerName}</p>
                {order.customerPhone && (
                  <a href={`tel:${order.customerPhone}`} className="mt-1 block text-[11px] text-primary hover:underline">
                    {order.customerPhone}
                  </a>
                )}
                {order.customerEmail && (
                  <a href={`mailto:${order.customerEmail}`} className="mt-0.5 block text-[11px] text-text4 hover:underline">
                    {order.customerEmail}
                  </a>
                )}
              </div>
              <div>
                <p className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">Shipping Address</p>
                <p className="mt-1 text-[11px] leading-[1.5] text-text2">
                  {[
                    order.shippingAddress,
                    order.shippingCity,
                    order.shippingState,
                    order.shippingPincode,
                    order.shippingCountry !== "IN" ? order.shippingCountry : null,
                  ]
                    .filter(Boolean)
                    .join(", ") || "--"}
                </p>
              </div>
            </div>
          </div>
          </>)}
        </div>

        {/* Right column (1/3) */}
        <div className="flex flex-col gap-6">
          {!isPacker && (<>
          {/* Payment Card */}
          <div className="rounded-lg border border-border bg-card p-4">
            <h3 className="mb-3 text-[13px] font-semibold text-foreground">Payment</h3>
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] text-text4">Method</span>
                <span className={`inline-block rounded px-2 py-0.5 text-[10px] font-semibold ${order.isCod ? "bg-[#fef3c7] text-[#92400e]" : "bg-[#d1fae5] text-[#065f46]"}`}>
                  {order.isCod ? "COD" : "Prepaid"}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[11px] text-text4">Amount</span>
                <span className="text-[13px] font-bold" style={{ fontVariantNumeric: "tabular-nums" }}>
                  {formatCurrency(Number(order.totalAmount))}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[11px] text-text4">Status</span>
                <span className={`inline-block rounded px-2 py-0.5 text-[10px] font-semibold ${order.paymentStatus === "paid" ? "bg-[#d1fae5] text-[#065f46]" : order.paymentStatus === "cod" ? "bg-[#fef3c7] text-[#92400e]" : "bg-[#dbeafe] text-[#1e40af]"}`}>
                  {order.paymentStatus === "cod" ? "COD" : order.paymentStatus.charAt(0).toUpperCase() + order.paymentStatus.slice(1)}
                </span>
              </div>
              {order.payment && (
                <>
                  <div className="my-1 border-t border-border" />
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-text4">Expected</span>
                    <span className="text-[11px]" style={{ fontVariantNumeric: "tabular-nums" }}>
                      {formatCurrency(Number(order.payment.expectedAmount))}
                    </span>
                  </div>
                  {order.payment.receivedAmount && (
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] text-text4">Received</span>
                      <span className="text-[11px]" style={{ fontVariantNumeric: "tabular-nums" }}>
                        {formatCurrency(Number(order.payment.receivedAmount))}
                      </span>
                    </div>
                  )}
                  {order.payment.commissionCharged && (
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] text-text4">Commission</span>
                      <span className="text-[11px] text-[#dc2626]" style={{ fontVariantNumeric: "tabular-nums" }}>
                        -{formatCurrency(Number(order.payment.commissionCharged))}
                      </span>
                    </div>
                  )}
                  {order.payment.netPayable && (
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] text-text4">Net Payable</span>
                      <span className="text-[12px] font-semibold" style={{ fontVariantNumeric: "tabular-nums" }}>
                        {formatCurrency(Number(order.payment.netPayable))}
                      </span>
                    </div>
                  )}
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-text4">Settlement</span>
                    <span className={`inline-block rounded px-2 py-0.5 text-[10px] font-semibold ${order.payment.status === "settled" ? "bg-[#d1fae5] text-[#065f46]" : "bg-[#fef9c3] text-[#854d0e]"}`}>
                      {order.payment.status.charAt(0).toUpperCase() + order.payment.status.slice(1)}
                    </span>
                  </div>
                </>
              )}
            </div>
          </div>
          </>)}

          {/* Shipping Card */}
          <div className="rounded-lg border border-border bg-card p-4">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-[13px] font-semibold text-foreground">Shipping</h3>
              <button
                onClick={() => {
                  navigator.clipboard
                    .writeText(`${window.location.origin}/track/${order.id}`)
                    .then(() => showToast("Customer tracking link copied", "success"))
                    .catch(() => showToast("Could not copy link", "error"));
                }}
                title="Copy a public tracking link to share with the customer"
                className="flex h-6 items-center gap-1 rounded-md border border-border2 px-2 text-[10px] font-semibold text-text2 hover:bg-background"
              >
                <Link2 className="h-3 w-3" />
                Customer link
              </button>
            </div>
            {order.shipment ? (
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-text4">Courier</span>
                  <span className="text-[11px] font-medium">{order.shipment.courierName || order.shipment.aggregator}</span>
                </div>
                {order.shipment.awbNumber && (
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-text4">AWB</span>
                    <span className="text-[11px] font-medium" style={{ fontVariantNumeric: "tabular-nums" }}>{order.shipment.awbNumber}</span>
                  </div>
                )}
                {order.shipment.trackingNumber && (
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-text4">Tracking</span>
                    <span className="text-[11px] font-medium" style={{ fontVariantNumeric: "tabular-nums" }}>{order.shipment.trackingNumber}</span>
                  </div>
                )}
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-text4">Status</span>
                  <span className={`inline-block rounded px-2 py-0.5 text-[10px] font-semibold ${getStatusColor(order.shipment.status)}`}>
                    {order.shipment.status.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())}
                  </span>
                </div>
                {order.shipment.estimatedDelivery && (
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-text4">Est. Delivery</span>
                    <span className="text-[11px]" style={{ fontVariantNumeric: "tabular-nums" }}>{formatDate(order.shipment.estimatedDelivery)}</span>
                  </div>
                )}
                {order.shipment.shippingCost && (
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-text4">Cost</span>
                    <span className="text-[11px]" style={{ fontVariantNumeric: "tabular-nums" }}>{formatCurrency(Number(order.shipment.shippingCost))}</span>
                  </div>
                )}
                <div className="mt-1 flex gap-2">
                  {(order.shipment.awbNumber || order.shipment.trackingNumber || order.trackingNumber) && (
                    <a
                      href={getTrackingUrl(
                        order.shipment.courierName || order.courierName,
                        (order.shipment.awbNumber || order.shipment.trackingNumber || order.trackingNumber)!
                      )}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex h-7 items-center gap-1 rounded-md bg-primary px-2 text-[10px] font-semibold text-primary-foreground hover:opacity-90"
                    >
                      <ExternalLink className="h-3 w-3" />
                      Track
                    </a>
                  )}
                  {order.shipment.labelUrl && (
                    <a
                      href={order.shipment.labelUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex h-7 items-center gap-1 rounded-md border border-border2 px-2 text-[10px] font-semibold text-text2 hover:bg-background"
                    >
                      <Download className="h-3 w-3" />
                      Label
                    </a>
                  )}
                  {order.shipment.manifestUrl && (
                    <a
                      href={order.shipment.manifestUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex h-7 items-center gap-1 rounded-md border border-border2 px-2 text-[10px] font-semibold text-text2 hover:bg-background"
                    >
                      <FileText className="h-3 w-3" />
                      Manifest
                    </a>
                  )}
                </div>
              </div>
            ) : order.trackingNumber ? (
              // Shipped by the marketplace/courier directly — no Shiprocket record,
              // but the order itself carries the tracking details.
              <div className="flex flex-col gap-2">
                {order.courierName && (
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-text4">Courier</span>
                    <span className="text-[11px] font-medium">{order.courierName}</span>
                  </div>
                )}
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-text4">Tracking</span>
                  <span className="text-[11px] font-medium" style={{ fontVariantNumeric: "tabular-nums" }}>{order.trackingNumber}</span>
                </div>
                <div className="mt-1">
                  <a
                    href={getTrackingUrl(order.courierName, order.trackingNumber)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-7 items-center gap-1 rounded-md bg-primary px-2 text-[10px] font-semibold text-primary-foreground hover:opacity-90"
                  >
                    <ExternalLink className="h-3 w-3" />
                    Track
                  </a>
                </div>
              </div>
            ) : (
              <div className="flex flex-col items-center py-4 text-center">
                <Truck className="h-6 w-6 text-text4" />
                <p className="mt-2 text-[11px] text-text4">Not shipped yet</p>
                <button
                  onClick={bookShipping}
                  disabled={bookingShipment}
                  className="mt-2 flex h-8 items-center gap-1 rounded-md bg-primary px-3 text-[11px] font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
                >
                  {bookingShipment ? <Loader2 className="h-3 w-3 animate-spin" /> : <Package className="h-3 w-3" />}
                  Book Shipping
                </button>
              </div>
            )}
          </div>

          {/* Invoice Card */}
          <div className="rounded-lg border border-border bg-card p-4">
            <h3 className="mb-3 text-[13px] font-semibold text-foreground">Invoice</h3>
            {order.invoice ? (
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-text4">Invoice #</span>
                  <span className="text-[11px] font-medium">{order.invoice.invoiceNumber}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-text4">Date</span>
                  <span className="text-[11px]" style={{ fontVariantNumeric: "tabular-nums" }}>{formatDate(order.invoice.invoiceDate)}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-text4">Amount</span>
                  <span className="text-[11px] font-semibold" style={{ fontVariantNumeric: "tabular-nums" }}>{formatCurrency(Number(order.invoice.totalAmount))}</span>
                </div>
                <div className="mt-1 flex gap-2">
                  {order.invoice.pdfUrl && (
                    <a
                      href={order.invoice.pdfUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex h-7 items-center gap-1 rounded-md border border-border2 px-2 text-[10px] font-semibold text-text2 hover:bg-background"
                    >
                      <Download className="h-3 w-3" />
                      Download PDF
                    </a>
                  )}
                  <button
                    onClick={printInvoice}
                    className="flex h-7 items-center gap-1 rounded-md border border-border2 px-2 text-[10px] font-semibold text-text2 hover:bg-background"
                  >
                    <Printer className="h-3 w-3" />
                    Print
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col items-center py-4 text-center">
                <FileText className="h-6 w-6 text-text4" />
                <p className="mt-2 text-[11px] text-text4">No invoice generated</p>
                <button
                  onClick={generateInvoice}
                  disabled={generatingInvoice}
                  className="mt-2 flex h-8 items-center gap-1 rounded-md bg-primary px-3 text-[11px] font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
                >
                  {generatingInvoice ? <Loader2 className="h-3 w-3 animate-spin" /> : <FileText className="h-3 w-3" />}
                  Generate Invoice
                </button>
              </div>
            )}
          </div>

          {/* Actions Card */}
          <div className="rounded-lg border border-border bg-card p-4">
            <h3 className="mb-3 text-[13px] font-semibold text-foreground">Actions</h3>
            <div className="flex flex-col gap-2">
              {order.customerPhone && (
                <button
                  onClick={sendWhatsApp}
                  disabled={sendingNotify}
                  className="flex h-9 w-full items-center justify-center gap-2 rounded-md border border-[#25d366] text-[11px] font-semibold text-[#25d366] hover:bg-[#25d366]/10 disabled:opacity-50"
                >
                  {sendingNotify ? <Loader2 className="h-3 w-3 animate-spin" /> : <MessageCircle className="h-3.5 w-3.5" />}
                  Send WhatsApp Notification
                </button>
              )}
              {order.status === "delivered" && (
                <button
                  onClick={() => router.push("/returns")}
                  className="flex h-9 w-full items-center justify-center gap-2 rounded-md border border-border2 text-[11px] font-semibold text-text2 hover:bg-background"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  View Returns
                </button>
              )}
              {order.status !== "cancelled" && order.status !== "delivered" && order.status !== "returned" && order.status !== "rto" && (
                <button
                  onClick={() => {
                    setSelectedStatus("cancelled");
                    updateStatus();
                  }}
                  className="flex h-9 w-full items-center justify-center gap-2 rounded-md border border-[#dc2626] text-[11px] font-semibold text-[#dc2626] hover:bg-[#fef2f2]"
                >
                  <XCircle className="h-3.5 w-3.5" />
                  Cancel Order
                </button>
              )}
            </div>

            {/* Return info if exists */}
            {order.return && (
              <div className="mt-4 border-t border-border pt-3">
                <p className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">Return</p>
                <div className="mt-2 flex flex-col gap-1">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-text4">Reason</span>
                    <span className="text-[11px]">{order.return.reason.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-text4">Status</span>
                    <span className={`inline-block rounded px-2 py-0.5 text-[10px] font-semibold ${getStatusColor(order.return.status)}`}>
                      {order.return.status.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())}
                    </span>
                  </div>
                  {order.return.refundAmount && (
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] text-text4">Refund</span>
                      <span className="text-[11px] font-semibold" style={{ fontVariantNumeric: "tabular-nums" }}>{formatCurrency(Number(order.return.refundAmount))}</span>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Notes */}
          {order.notes && (
            <div className="rounded-lg border border-border bg-card p-4">
              <h3 className="mb-2 text-[13px] font-semibold text-foreground">Notes</h3>
              <p className="text-[11px] leading-[1.5] text-text2">{order.notes}</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
