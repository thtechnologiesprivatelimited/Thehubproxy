"use client";

import { useState, useEffect, useCallback } from "react";
import { useRouter } from "next/navigation";
import { apiCall } from "@/lib/api";
import {
  ShoppingCart,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Printer,
  FileText,
  CheckCheck,
  Check,
  Download,
  MessageCircle,
  Search,
  X,
  SlidersHorizontal,
  MoreHorizontal,
  AlertTriangle,
} from "lucide-react";
import { formatCurrency, getTrackingUrl } from "@/lib/utils";
import { generateInvoiceHTML } from "@/lib/invoice-print";
import { showToast } from "@/lib/toast";
import { usePermissions } from "@/lib/permissions";
import { OrderImport } from "@/components/order-import";
import { generateInvoicesHTML } from "@/lib/invoice-print";
import { generateManifestHTML, type Manifest } from "@/lib/manifest-print";
import { useAbortSignal } from "@/lib/use-abort-signal";

type Order = {
  id: string;
  orderNumber: string;
  channel: string;
  status: string;
  customerName: string;
  customerPhone: string | null;
  customerCity?: string;
  productName?: string;
  productImage?: string;
  totalAmount: string;
  paymentStatus: string;
  paymentMethod: string | null;
  isCod: boolean;
  dispatchHoursLeft?: number | null;
  riskLevel?: string | null;
  riskScore?: number | null;
  riskReasons?: string | null;
  isFraud?: boolean;
  fraudReason?: string;
  slaHours?: number;
  orderedAt: string;
  shippedAt: string | null;
  deliveredAt: string | null;
  trackingNumber: string | null;
  courierName: string | null;
};

const channelDotColors: Record<string, string> = {
  shopify: "#96bf48",
  amazon: "#ff9900",
  flipkart: "#2874f0",
  meesho: "#e91e63",
  ondc: "#1a73e8",
  manual: "#9ca3af",
};

const statusFilterTabs = [
  { value: "", label: "All" },
  { value: "pending", label: "New" },
  { value: "ready_to_ship", label: "To Ship" },
  { value: "shipped", label: "Shipped" },
  { value: "delivered", label: "Done" },
];

// Map status to demo-style tag classes
function getStatusTag(status: string): { label: string; className: string } {
  switch (status) {
    case "pending":
      return { label: "New", className: "bg-[#dbeafe] text-[#1e40af]" };
    case "confirmed":
    case "processing":
      return { label: "Packed", className: "bg-[#e0e7ff] text-[#3730a3]" };
    case "ready_to_ship":
      return { label: "Packed", className: "bg-[#e0e7ff] text-[#3730a3]" };
    case "shipped":
    case "in_transit":
    case "out_for_delivery":
      return { label: "Shipped", className: "bg-[#d1fae5] text-[#065f46]" };
    case "delivered":
      return { label: "Done", className: "bg-[#f0fdf4] text-[#15803d]" };
    case "cancelled":
      return { label: "Cancelled", className: "bg-[#fef2f2] text-[#991b1b]" };
    case "returned":
    case "rto":
      return { label: "RTO", className: "bg-[#fef2f2] text-[#991b1b]" };
    default:
      return { label: status, className: "bg-[#f3f4f6] text-[#6b7280]" };
  }
}

// Map status to action button
function getActionButton(status: string): { label: string; className: string; nextStatus: string } | null {
  switch (status) {
    case "pending":
      return { label: "Accept", className: "bg-green text-[#fafafa]", nextStatus: "confirmed" };
    case "confirmed":
    case "processing":
    case "ready_to_ship":
      return { label: "Ship", className: "bg-primary text-[#fafafa]", nextStatus: "shipped" };
    case "shipped":
    case "in_transit":
    case "out_for_delivery":
      return { label: "Track", className: "bg-transparent text-primary border border-accent-border", nextStatus: "" };
    default:
      return null;
  }
}

// SLA badge
function getSLABadge(status: string, slaHours?: number): { text: string; className: string } | null {
  if (status === "delivered" || status === "cancelled" || status === "returned" || status === "rto" || status === "shipped" || status === "in_transit" || status === "out_for_delivery") {
    return null;
  }
  if (slaHours === undefined || slaHours === null) return null;
  if (slaHours <= 3) {
    return { text: `${slaHours}h`, className: "bg-[#fef9c3] text-[#854d0e]" };
  }
  return { text: `${slaHours}h`, className: "bg-[#dcfce7] text-[#166534]" };
}

export default function OrdersPage() {
  const router = useRouter();
  const getSignal = useAbortSignal();
  const [orders, setOrders] = useState<Order[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [statusFilter, setStatusFilter] = useState("");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [channelFilter, setChannelFilter] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [loading, setLoading] = useState(true);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [generatingInvoices, setGeneratingInvoices] = useState(false);
  const { role, hasPermission } = usePermissions();
  // Buyer identity is stripped server-side for packers; this keeps the table
  // from carrying an empty column where a customer used to be.
  const isPacker = role === "packer";
  const [sendingNotifyId, setSendingNotifyId] = useState<string | null>(null);
  const [printingInvoiceId, setPrintingInvoiceId] = useState<string | null>(null);
  const [showFilters, setShowFilters] = useState(false);
  const [showMenu, setShowMenu] = useState(false);

  const activeFilterCount = [channelFilter, fromDate, toDate].filter(Boolean).length;
  const clearFilters = () => {
    setChannelFilter("");
    setFromDate("");
    setToDate("");
  };

  // Close the overflow menu on any outside click
  useEffect(() => {
    if (!showMenu) return;
    const close = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest("[data-orders-menu]")) setShowMenu(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [showMenu]);

  const fetchOrders = useCallback(async () => {
    setLoading(true);
    const signal = getSignal();
    try {
      const params = new URLSearchParams();
      params.set(
        "input",
        JSON.stringify({
          json: {
            page,
            pageSize: 20,
            status: statusFilter || undefined,
            search: debouncedSearch || undefined,
            channel: channelFilter || undefined,
            fromDate: fromDate || undefined,
            toDate: toDate ? `${toDate}T23:59:59` : undefined,
          },
        })
      );
      const data = await apiCall(`orders.list?${params}`, { signal });
      if (signal.aborted) return;
      if (data?.json) {
        setOrders(data.json.data);
        setTotal(data.json.total);
        setTotalPages(data.json.totalPages);
      }
    } catch {
      if (signal.aborted) return;
      setOrders([]);
    }
    if (!signal.aborted) setLoading(false);
  }, [page, statusFilter, debouncedSearch, channelFilter, fromDate, toDate]);

  useEffect(() => {
    fetchOrders();
  }, [fetchOrders]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), 400);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    setPage(1);
    setSelectedIds(new Set());
  }, [statusFilter, debouncedSearch, channelFilter, fromDate, toDate]);

  const updateStatus = async (orderId: string, newStatus: string) => {
    if (!newStatus) return; // Track action — no status update
    setUpdatingId(orderId);
    try {
      await apiCall("orders.updateStatus", {
        method: "POST",
        body: JSON.stringify({ id: orderId, status: newStatus }),
      });
      fetchOrders();
    } catch {
      showToast("Failed to update order status", "error");
    }
    setUpdatingId(null);
  };

  const [acceptingAll, setAcceptingAll] = useState(false);
  /**
   * Accept every selected new order.
   *
   * Was a serial loop calling orders.updateStatus once per order — twenty
   * selected orders meant twenty sequential round trips to a free-tier API,
   * and the first one paying for a cold start. bulk.updateOrderStatus has
   * always taken batches of 100.
   */
  const handleAcceptAll = async () => {
    const targets = orders.filter((o) =>
      selectedIds.size > 0
        ? selectedIds.has(o.id) && o.status === "pending"
        : o.status === "pending"
    );
    if (targets.length === 0) {
      showToast("No new orders to accept", "error");
      return;
    }

    setAcceptingAll(true);
    const ids = targets.map((o) => o.id);
    let ok = 0;
    try {
      for (let i = 0; i < ids.length; i += 100) {
        const batch = ids.slice(i, i + 100);
        const res = await apiCall<{ updated?: number }>(
          "bulk.updateOrderStatus",
          {
            method: "POST",
            body: JSON.stringify({ orderIds: batch, status: "confirmed" }),
          }
        );
        ok += res?.updated ?? batch.length;
      }
      showToast(
        `Accepted ${ok} of ${targets.length} orders`,
        ok === targets.length ? "success" : "error"
      );
    } catch {
      showToast("Could not accept those orders", "error");
    } finally {
      setAcceptingAll(false);
      fetchOrders();
    }
  };

  const toggleSelect = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selectedIds.size === orders.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(orders.map(o => o.id)));
    }
  };

  const handleExportCSV = async () => {
    try {
      const params = new URLSearchParams();
      params.set(
        "input",
        JSON.stringify({ json: { status: statusFilter || undefined } })
      );
      const data = await apiCall(`csv.exportOrders?${params}`);
      const csvContent = data?.json || data;
      if (!csvContent) return;
      const blob = new Blob([csvContent], { type: "text/csv" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `orders-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      showToast("Failed to export CSV", "error");
    }
  };

  /**
   * Open shipping labels for the selected orders.
   *
   * Was broken three ways: it POSTed to a tRPC *query*, read a `labelUrls`
   * field the API never returned, and said nothing when an order had no
   * shipment booked - so it failed silently on exactly the orders you would
   * try it on first.
   */
  const handleBulkPrintLabels = async () => {
    if (selectedIds.size === 0) return;
    try {
      const params = new URLSearchParams();
      params.set("input", JSON.stringify({ orderIds: Array.from(selectedIds) }));
      const data = await apiCall<{
        labels: Array<{ orderNumber: string; labelUrl: string | null }>;
        total: number;
        missing: number;
      }>(`bulk.getLabels?${params}`);

      const labels = data?.labels ?? [];
      const withUrl = labels.filter((l) => l.labelUrl);

      if (withUrl.length === 0) {
        showToast(
          labels.length === 0
            ? "No shipments booked yet for these orders. Book shipping first."
            : "Shipments exist but the courier has not returned labels yet.",
          "info"
        );
        return;
      }

      withUrl.forEach((l) => window.open(l.labelUrl as string, "_blank"));
      const skipped = selectedIds.size - withUrl.length;
      showToast(
        skipped > 0
          ? `Opened ${withUrl.length} labels. ${skipped} order(s) have no label yet.`
          : `Opened ${withUrl.length} labels`,
        "success"
      );
    } catch {
      showToast("Could not fetch labels", "error");
    }
  };

  const handleBulkInvoices = async () => {
    if (selectedIds.size === 0 || generatingInvoices) return;
    const ids = Array.from(selectedIds);
    setGeneratingInvoices(true);
    try {
      // The endpoint caps at 100 per call.
      const batches: string[][] = [];
      for (let i = 0; i < ids.length; i += 100) batches.push(ids.slice(i, i + 100));

      let failed = 0;
      for (const batch of batches) {
        const res = await apiCall<{ failed?: number }>("bulk.generateInvoices", {
          method: "POST",
          body: JSON.stringify({ orderIds: batch }),
        });
        failed += res?.failed ?? 0;
      }

      const collected: unknown[] = [];
      for (const batch of batches) {
        const params = new URLSearchParams();
        params.set("input", JSON.stringify({ orderIds: batch }));
        const data = await apiCall<{ invoices?: unknown[] }>(
          `bulk.getInvoices?${params}`
        );
        if (data?.invoices) collected.push(...data.invoices);
      }

      if (collected.length === 0) {
        showToast("No invoices could be generated for those orders", "error");
        return;
      }

      const printWindow = window.open("", "_blank");
      if (!printWindow) {
        showToast("Allow pop-ups to print invoices", "error");
        return;
      }
      printWindow.document.write(generateInvoicesHTML(collected));
      printWindow.document.close();
      printWindow.focus();
      printWindow.print();

      showToast(
        failed > 0
          ? `${collected.length} invoices ready, ${failed} could not be generated`
          : `${collected.length} invoices ready to print`,
        failed > 0 ? "info" : "success"
      );
    } catch {
      showToast("Could not generate invoices", "error");
    } finally {
      setGeneratingInvoices(false);
    }
  };

  /**
   * Courier pickup manifest for the selected orders.
   *
   * The endpoint takes shipmentIds, not orderIds, so the shipments are looked
   * up first. It also returns structured data rather than a URL - the old code
   * opened `manifest.url`, which never existed.
   */
  const handleGenerateManifest = async () => {
    if (selectedIds.size === 0) return;
    try {
      const lp = new URLSearchParams();
      lp.set("input", JSON.stringify({ orderIds: Array.from(selectedIds) }));
      const labelData = await apiCall<{
        labels: Array<{ shipmentId: string }>;
      }>(`bulk.getLabels?${lp}`);

      const shipmentIds = (labelData?.labels ?? []).map((l) => l.shipmentId);
      if (shipmentIds.length === 0) {
        showToast("No shipments booked yet for these orders", "info");
        return;
      }

      const mp = new URLSearchParams();
      mp.set("input", JSON.stringify({ shipmentIds }));
      const manifest = await apiCall<Manifest>(`bulk.generateManifest?${mp}`);
      if (!manifest?.shipments?.length) {
        showToast("Nothing to put on a manifest", "info");
        return;
      }

      const win = window.open("", "_blank");
      if (!win) {
        showToast("Allow pop-ups to print the manifest", "error");
        return;
      }
      win.document.write(generateManifestHTML(manifest));
      win.document.close();
      win.focus();
      win.print();
    } catch {
      showToast("Could not generate the manifest", "error");
    }
  };

  const getNotifyType = (status: string): string => {
    switch (status) {
      case "shipped":
      case "in_transit":
      case "out_for_delivery":
        return "shipped";
      case "delivered":
        return "delivered";
      case "returned":
      case "rto":
        return "return";
      default:
        return "confirmation";
    }
  };

  const handlePrintInvoice = async (orderId: string) => {
    setPrintingInvoiceId(orderId);
    try {
      // Generate invoice (creates if not exists)
      await apiCall("invoices.generate", {
        method: "POST",
        body: JSON.stringify({ orderId }),
      });

      // Fetch the invoice data
      const params = new URLSearchParams();
      params.set("input", JSON.stringify({ orderId }));
      const data = await apiCall(`invoices.getByOrder?${params}`);
      const invoice = data?.json;

      if (!invoice) {
        setPrintingInvoiceId(null);
        return;
      }

      // Open print window
      const printWindow = window.open("", "_blank");
      if (!printWindow) {
        setPrintingInvoiceId(null);
        return;
      }
      printWindow.document.write(generateInvoiceHTML(invoice));
      printWindow.document.close();
      printWindow.print();
    } catch {
      showToast("Failed to print invoice", "error");
    }
    setPrintingInvoiceId(null);
  };


  const sendWhatsAppNotify = async (orderId: string, status: string) => {
    setSendingNotifyId(orderId);
    try {
      await apiCall("notifications.sendOrderNotification", {
        method: "POST",
        body: JSON.stringify({
          json: { orderId, type: getNotifyType(status) },
        }),
      });
    } catch {
      showToast("Failed to send notification", "error");
    }
    setSendingNotifyId(null);
  };

  return (
    <div>
      {/* Orders Table Wrapper */}
      <div className="rounded-xl border border-border bg-card overflow-hidden">
        {/* Filter Tabs + Actions */}
        <div className="flex items-center gap-2 border-b border-border px-4 py-2">
          {statusFilterTabs.map((tab) => (
            <button
              key={tab.value}
              onClick={() => setStatusFilter(tab.value)}
              className={`rounded px-2 py-1 text-xs font-medium transition-colors ${
                statusFilter === tab.value
                  ? "bg-accent-bg font-semibold text-primary"
                  : "text-text4 hover:bg-background hover:text-foreground"
              }`}
            >
              {tab.label}
              {tab.value === "" && total > 0 && (
                <span className="ml-0.5 text-[10px] opacity-60">{total}</span>
              )}
            </button>
          ))}
          <span className="flex-1" />

          {/* Search stays visible — it's the one control used constantly */}
          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-text4" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search orders"
              title="Search by order number, customer name, or phone"
              className="h-7 w-36 rounded border border-border2 bg-card pl-6 pr-2 text-xs text-foreground placeholder:text-text4 focus:border-primary focus:outline-none"
            />
          </div>

          {/* Channel + date range live behind this */}
          <button
            onClick={() => setShowFilters((v) => !v)}
            className={`flex h-7 items-center gap-1 rounded border px-2 text-[10px] font-semibold transition-colors ${
              activeFilterCount > 0 || showFilters
                ? "border-primary bg-accent-bg text-primary"
                : "border-border2 bg-card text-text2 hover:bg-background"
            }`}
          >
            <SlidersHorizontal className="h-3 w-3" />
            Filters
            {activeFilterCount > 0 && (
              <span className="ml-0.5 flex h-3.5 min-w-[14px] items-center justify-center rounded-full bg-primary px-1 text-[9px] font-bold text-primary-foreground">
                {activeFilterCount}
              </span>
            )}
          </button>

          {/* Page-level actions that aren't per-order */}
          <div className="relative" data-orders-menu>
            <button
              onClick={() => setShowMenu((v) => !v)}
              title="More actions"
              className="flex h-7 w-7 items-center justify-center rounded border border-border2 bg-card text-text3 hover:bg-background hover:text-foreground"
            >
              <MoreHorizontal className="h-3.5 w-3.5" />
            </button>
            {showMenu && (
              <div className="absolute right-0 top-8 z-20 w-52 overflow-hidden rounded-lg border border-border bg-card py-1 shadow-[0_4px_16px_rgba(0,0,0,0.1)]">
                <button
                  onClick={() => {
                    setShowMenu(false);
                    handleAcceptAll();
                  }}
                  disabled={acceptingAll}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-foreground hover:bg-background disabled:opacity-50"
                >
                  {acceptingAll ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <CheckCheck className="h-3.5 w-3.5 text-text3" />
                  )}
                  Accept all new orders
                </button>
                {/* Exporting every buyer's name, phone and address is a
                    different act from viewing one order, so it sits behind its
                    own permission rather than orders.view. */}
                {hasPermission("data.export") && (
                  <button
                    onClick={() => {
                      setShowMenu(false);
                      handleExportCSV();
                    }}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-foreground hover:bg-background"
                  >
                    <Download className="h-3.5 w-3.5 text-text3" />
                    Export CSV
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Import orders from a marketplace export — the route for every
            marketplace that will not give a small platform API access. */}
        {hasPermission("orders.create") && (
          <div className="border-b border-border px-4 py-2">
            <OrderImport onImported={() => fetchOrders()} />
          </div>
        )}

        {/* Filter drawer — opens only when asked for */}
        {showFilters && (
          <div className="flex flex-wrap items-center gap-2 border-b border-border bg-background px-4 py-2">
            <select
              value={channelFilter}
              onChange={(e) => setChannelFilter(e.target.value)}
              className="h-7 rounded border border-border2 bg-card px-1.5 text-xs text-text2 focus:border-primary focus:outline-none"
            >
              <option value="">All channels</option>
              <option value="amazon">Amazon</option>
              <option value="flipkart">Flipkart</option>
              <option value="meesho">Meesho</option>
              <option value="shopify">Shopify</option>
              <option value="woocommerce">WooCommerce</option>
              <option value="ondc">ONDC</option>
              <option value="manual">Manual</option>
            </select>
            <span className="ml-1 text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
              From
            </span>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="h-7 rounded border border-border2 bg-card px-1.5 text-xs text-text2 focus:border-primary focus:outline-none"
            />
            <span className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
              To
            </span>
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="h-7 rounded border border-border2 bg-card px-1.5 text-xs text-text2 focus:border-primary focus:outline-none"
            />
            {activeFilterCount > 0 && (
              <button
                onClick={clearFilters}
                className="flex h-7 items-center gap-1 rounded px-2 text-[10px] font-semibold text-text3 hover:bg-card hover:text-foreground"
              >
                <X className="h-3 w-3" />
                Clear
              </button>
            )}
          </div>
        )}

        {/* Bulk actions appear only once rows are picked */}
        {selectedIds.size > 0 && (
          <div className="flex items-center gap-2 border-b border-border bg-accent-bg px-4 py-2">
            <span className="text-[11px] font-semibold text-primary">
              {selectedIds.size} selected
            </span>
            <span className="flex-1" />
            <button
              onClick={handleBulkPrintLabels}
              className="flex h-7 items-center gap-1 rounded border border-border2 bg-card px-2 text-[10px] font-semibold text-text2 hover:bg-background"
            >
              <Printer className="h-3 w-3" />
              Print Labels
            </button>
            <button
              onClick={handleBulkInvoices}
              disabled={generatingInvoices}
              className="flex h-7 items-center gap-1 rounded border border-border2 bg-card px-2 text-[10px] font-semibold text-text2 hover:bg-background disabled:opacity-50"
            >
              {generatingInvoices ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <FileText className="h-3 w-3" />
              )}
              Invoices ({selectedIds.size})
            </button>
            <button
              onClick={handleGenerateManifest}
              className="flex h-7 items-center gap-1 rounded border border-border2 bg-card px-2 text-[10px] font-semibold text-text2 hover:bg-background"
            >
              <FileText className="h-3 w-3" />
              Manifest
            </button>
            <button
              onClick={handleAcceptAll}
              disabled={acceptingAll}
              className="flex h-7 items-center gap-1 rounded bg-primary px-2 text-[10px] font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              {acceptingAll ? <Loader2 className="h-3 w-3 animate-spin" /> : <CheckCheck className="h-3 w-3" />}
              Accept
            </button>
            <button
              onClick={() => setSelectedIds(new Set())}
              title="Clear selection"
              className="flex h-7 w-7 items-center justify-center rounded text-text3 hover:bg-card hover:text-foreground"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}

        {/* Table */}
        {loading ? (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="h-5 w-5 animate-spin text-text4" />
          </div>
        ) : orders.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-background">
              <ShoppingCart className="h-5 w-5 text-text4" />
            </div>
            <p className="mt-4 text-[13px] font-semibold text-foreground">
              {statusFilter ? "No orders with this status" : "No orders yet"}
            </p>
            <p className="mt-1 text-[10px] text-text4">
              {statusFilter
                ? "Try a different filter."
                : "Orders from connected channels will appear here."}
            </p>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse">
                <thead>
                  <tr>
                    <th className="w-7 border-b border-border bg-background px-4 py-2 text-left">
                      <input
                        type="checkbox"
                        checked={selectedIds.size === orders.length && orders.length > 0}
                        onChange={toggleSelectAll}
                        className="h-4 w-4 cursor-pointer accent-primary"
                      />
                    </th>
                    <th className="border-b border-border bg-background px-4 py-2 text-left text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                      Order
                    </th>
                    <th className="border-b border-border bg-background px-4 py-2 text-left text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                      Channel
                    </th>
                    <th className="border-b border-border bg-background px-4 py-2 text-left text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                      Product
                    </th>
                    <th className="border-b border-border bg-background px-4 py-2 text-right text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                      Amount
                    </th>
                    <th className="border-b border-border bg-background px-4 py-2 text-left text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                      Type
                    </th>
                    <th className="border-b border-border bg-background px-4 py-2 text-left text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                      Status
                    </th>
                    <th className="border-b border-border bg-background px-4 py-2 text-left text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                      SLA
                    </th>
                    <th className="border-b border-border bg-background px-4 py-2" />
                  </tr>
                </thead>
                <tbody>
                  {orders.map((order) => {
                    const statusTag = getStatusTag(order.status);
                    const action = order.isFraud
                      ? { label: "Block", className: "bg-red text-[#fafafa]", nextStatus: "cancelled" }
                      : getActionButton(order.status);
                    const sla = getSLABadge(order.status, order.slaHours);
                    const isFraud = order.isFraud;
                    const channelColor = channelDotColors[order.channel] || "#9ca3af";
                    const channelName = order.channel.charAt(0).toUpperCase() + order.channel.slice(1);
                    const isDelivered = order.status === "delivered";

                    return (
                      <tr
                        key={order.id}
                        onClick={() => router.push(`/orders/${order.id}`)}
                        className={`cursor-pointer transition-colors duration-100 ${
                          isFraud
                            ? "bg-red-bg hover:bg-[#fee2e2]"
                            : "hover:bg-[#fafaff]"
                        }`}
                      >
                        {/* Checkbox */}
                        <td className="border-b border-[#f7f7f7] px-4 py-2 align-middle" onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            checked={selectedIds.has(order.id)}
                            onChange={() => toggleSelect(order.id)}
                            className="h-4 w-4 cursor-pointer accent-primary"
                          />
                        </td>

                        {/* Order # */}
                        <td className="border-b border-[#f7f7f7] px-4 py-2 align-middle">
                          <span className="font-bold text-[13px]">#{order.orderNumber}</span>
                        </td>

                        {/* Channel */}
                        <td className="border-b border-[#f7f7f7] px-4 py-2 align-middle">
                          <span className="inline-flex items-center gap-1 text-xs text-text3">
                            <span
                              className="inline-block h-2 w-2 rounded-full"
                              style={{ backgroundColor: channelColor }}
                            />
                            {channelName}
                          </span>
                        </td>

                        {/* Product */}
                        <td className="border-b border-[#f7f7f7] px-4 py-2 align-middle">
                          <div className="flex items-center gap-2">
                            <div
                              className="h-8 w-8 shrink-0 rounded-md border border-border bg-[#f5f5f5]"
                              style={
                                order.productImage
                                  ? {
                                      backgroundImage: `url(${order.productImage})`,
                                      backgroundSize: "cover",
                                      backgroundPosition: "center",
                                    }
                                  : {}
                              }
                            />
                            <div>
                              <div className="text-[13px] font-semibold">
                                {order.productName || `Order #${order.orderNumber}`}
                              </div>
                              <div className={`text-[10px] mt-0.5 ${isFraud ? "text-red" : "text-text4"}`}>
                                {isPacker
                                  ? `Order #${order.orderNumber}`
                                  : isFraud && order.fraudReason
                                    ? order.fraudReason
                                    : `${order.customerName}${order.customerCity ? ` · ${order.customerCity}` : ""}`}
                              </div>
                            </div>
                          </div>
                        </td>

                        {/* Amount */}
                        <td className="border-b border-[#f7f7f7] px-4 py-2 align-middle text-right text-[13px] font-bold">
                          {formatCurrency(Number(order.totalAmount))}
                        </td>

                        {/* Type (COD/Prepaid) */}
                        <td className="border-b border-[#f7f7f7] px-4 py-2 align-middle">
                          <span
                            className={`inline-block rounded px-2 py-0.5 text-[10px] font-semibold ${
                              order.isCod
                                ? "bg-[#fef3c7] text-[#92400e]"
                                : "bg-[#d1fae5] text-[#065f46]"
                            }`}
                          >
                            {order.isCod ? "COD" : "Prepaid"}
                          </span>
                          {/* A dispatch deadline only matters until it is
                              dispatched; after that the SLA is met. */}
                          {typeof order.dispatchHoursLeft === "number" &&
                            !["ready_to_ship", "shipped", "in_transit", "out_for_delivery", "delivered", "cancelled", "returned", "rto"].includes(
                              order.status
                            ) && (
                              <span
                                className={`mt-1 block text-[10px] font-semibold ${
                                  order.dispatchHoursLeft < 0
                                    ? "text-[#b91c1c]"
                                    : order.dispatchHoursLeft < 6
                                      ? "text-[#b45309]"
                                      : "text-text4"
                                }`}
                              >
                                {order.dispatchHoursLeft < 0
                                  ? `Dispatch overdue by ${Math.abs(Math.round(order.dispatchHoursLeft))}h`
                                  : `Dispatch in ${Math.round(order.dispatchHoursLeft)}h`}
                              </span>
                            )}
                          {order.riskLevel && order.riskLevel !== "low" && (
                            <span
                              title={order.riskReasons ?? undefined}
                              className={`mt-1 flex items-center gap-1 text-[10px] font-semibold ${
                                order.riskLevel === "high"
                                  ? "text-[#b91c1c]"
                                  : "text-[#b45309]"
                              }`}
                            >
                              <AlertTriangle className="h-3 w-3 shrink-0" />
                              {order.riskLevel === "high"
                                ? "High risk"
                                : "Medium risk"}
                            </span>
                          )}
                        </td>

                        {/* Status */}
                        <td className="border-b border-[#f7f7f7] px-4 py-2 align-middle">
                          <span
                            className={`inline-block rounded px-2 py-0.5 text-[10px] font-semibold ${
                              isFraud
                                ? "bg-[#fecaca] text-[#991b1b]"
                                : statusTag.className
                            }`}
                          >
                            {isFraud ? "Fraud" : statusTag.label}
                          </span>
                        </td>

                        {/* SLA */}
                        <td className="border-b border-[#f7f7f7] px-4 py-2 align-middle">
                          {sla ? (
                            <span className={`inline-block rounded px-2 py-0.5 text-[10px] font-semibold ${sla.className}`}>
                              {sla.text}{sla.className.includes("fef9c3") ? " ⚠" : ""}
                            </span>
                          ) : (
                            <span className="text-[10px] text-text4">--</span>
                          )}
                        </td>

                        {/* Action */}
                        <td className="border-b border-[#f7f7f7] px-4 py-2 align-middle" onClick={(e) => e.stopPropagation()}>
                          <div className="flex items-center gap-1">
                            {isDelivered ? (
                              <span className="text-green">
                                <Check className="h-4 w-4" />
                              </span>
                            ) : action ? (
                              <button
                                onClick={() => {
                                  if (action.label === "Track") {
                                    if (order.trackingNumber) {
                                      window.open(getTrackingUrl(order.courierName, order.trackingNumber), "_blank", "noopener");
                                    } else {
                                      showToast("No tracking number on this order yet", "error");
                                    }
                                    return;
                                  }
                                  updateStatus(order.id, action.nextStatus);
                                }}
                                disabled={updatingId === order.id}
                                className={`inline-flex min-h-7 items-center rounded-md px-2 py-1 text-[10px] font-semibold transition-all duration-150 hover:opacity-85 disabled:opacity-50 ${action.className}`}
                              >
                                {updatingId === order.id ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  action.label
                                )}
                              </button>
                            ) : null}
                            <button
                              onClick={() => handlePrintInvoice(order.id)}
                              disabled={printingInvoiceId === order.id}
                              title="Print invoice"
                              className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border2 text-text3 transition-all duration-150 hover:bg-background hover:text-foreground disabled:opacity-50"
                            >
                              {printingInvoiceId === order.id ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Printer className="h-3.5 w-3.5" />
                              )}
                            </button>
                            {order.customerPhone && (
                              <button
                                onClick={() => sendWhatsAppNotify(order.id, order.status)}
                                disabled={sendingNotifyId === order.id}
                                title="Send WhatsApp notification"
                                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border2 text-[#25d366] transition-all duration-150 hover:bg-[#25d366]/10 disabled:opacity-50"
                              >
                                {sendingNotifyId === order.id ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <MessageCircle className="h-3.5 w-3.5" />
                                )}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            {totalPages > 1 && (
              <div className="flex items-center justify-between border-t border-border px-4 py-3">
                <p className="text-[10px] text-text4">
                  Page {page} of {totalPages}
                </p>
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    disabled={page === 1}
                    className="flex h-7 w-7 items-center justify-center rounded border border-border2 hover:bg-background disabled:opacity-40"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                  <button
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    disabled={page === totalPages}
                    className="flex h-7 w-7 items-center justify-center rounded border border-border2 hover:bg-background disabled:opacity-40"
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
