"use client";

import { useState, useEffect, useCallback } from "react";
import { apiCall } from "@/lib/api";
import {
  Truck,
  ChevronLeft,
  ChevronRight,
  Loader2,
  ExternalLink,
  FileText,
  X,
} from "lucide-react";
import { formatCurrency, getTrackingUrl } from "@/lib/utils";
import { showToast } from "@/lib/toast";

type Shipment = {
  id: string;
  orderId: string;
  aggregator: string | null;
  courierName: string | null;
  trackingNumber: string | null;
  awbNumber: string | null;
  status: string;
  shippingCost: string | null;
  estimatedDelivery: string | null;
  deliveredAt: string | null;
  createdAt: string;
};

type ShipmentRow = {
  shipment: Shipment;
  orderNumber: string;
  customerName: string;
};

const statusConfig: Record<string, { label: string; color: string; bg: string }> = {
  created: { label: "Created", color: "text-amber-700", bg: "bg-amber-50" },
  pickup_scheduled: { label: "Pickup Scheduled", color: "text-blue-700", bg: "bg-blue-50" },
  picked_up: { label: "Picked Up", color: "text-blue-700", bg: "bg-blue-50" },
  in_transit: { label: "In Transit", color: "text-sky-700", bg: "bg-sky-50" },
  out_for_delivery: { label: "Out for Delivery", color: "text-teal-700", bg: "bg-teal-50" },
  delivered: { label: "Delivered", color: "text-emerald-700", bg: "bg-emerald-50" },
  rto_initiated: { label: "RTO Initiated", color: "text-red-700", bg: "bg-red-50" },
  rto_delivered: { label: "RTO Delivered", color: "text-red-700", bg: "bg-red-50" },
  cancelled: { label: "Cancelled", color: "text-red-700", bg: "bg-red-50" },
};

const statusFilters = [
  { value: "", label: "All" },
  { value: "created", label: "Created" },
  { value: "picked_up", label: "Picked Up" },
  { value: "in_transit", label: "In Transit" },
  { value: "out_for_delivery", label: "Out for Delivery" },
  { value: "delivered", label: "Delivered" },
];

export default function ShippingPage() {
  const [rows, setRows] = useState<ShipmentRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [statusFilter, setStatusFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  const fetchShipments = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      params.set(
        "input",
        JSON.stringify({
          json: {
            page,
            pageSize: 20,
            status: statusFilter || undefined,
          },
        })
      );
      const data = await apiCall(`shipping.list?${params}`);
      if (data?.json) {
        // API returns flat shipment rows with orderNumber/customerName joined
        // in; normalize to the nested shape this page renders.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const list = (data.json.data as any[]).map((r) =>
          r.shipment
            ? r
            : { shipment: r, orderNumber: r.orderNumber || "—", customerName: r.customerName || "—" }
        );
        setRows(list);
        setTotal(data.json.total);
        setTotalPages(data.json.totalPages);
      }
    } catch {
      showToast("Failed to load shipments", "error");
      setRows([]);
    }
    setLoading(false);
  }, [page, statusFilter]);

  // A booked shipment the seller cannot print is a parcel that never leaves.
  const openLabel = async (shipmentId: string) => {
    setBusyId(shipmentId);
    try {
      const params = new URLSearchParams();
      params.set("input", JSON.stringify({ json: { shipmentId } }));
      const data = await apiCall(`shipping.getLabel?${params}`);
      // getLabel returns a bare URL string, so there is no `.json` to read.
      const url = typeof data === "string" ? data : data?.json;
      if (typeof url === "string" && url) {
        window.open(url, "_blank", "noopener,noreferrer");
      } else {
        showToast("The courier has not generated a label for this shipment yet", "error");
      }
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Could not fetch the label", "error");
    }
    setBusyId(null);
  };

  const cancelShipment = async (shipmentId: string, awb: string | null) => {
    if (
      !window.confirm(
        `Cancel this shipment${awb ? ` (${awb})` : ""}? The order goes back to the dispatch queue and this AWB stops working.`
      )
    )
      return;
    setBusyId(shipmentId);
    try {
      const data = await apiCall("shipping.cancel", {
        method: "POST",
        body: JSON.stringify({ shipmentId }),
      });
      const res = data?.json;
      if (res?.success) {
        // The marketplace was told this shipped when it was booked. That cannot
        // be undone from here, and a dead AWB counts against the seller — so it
        // stays on screen until dismissed rather than vanishing with a toast.
        if (res.channelWarning) {
          window.alert(res.channelWarning);
        } else {
          showToast("Shipment cancelled", "success");
        }
        fetchShipments();
      } else {
        showToast("The courier refused the cancellation", "error");
      }
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Could not cancel", "error");
    }
    setBusyId(null);
  };

  useEffect(() => {
    fetchShipments();
  }, [fetchShipments]);

  useEffect(() => {
    setPage(1);
  }, [statusFilter]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-xl font-semibold text-foreground">Shipping</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {total} shipment{total !== 1 ? "s" : ""} across all channels
        </p>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2">
        {statusFilters.map((filter) => (
          <button
            key={filter.value}
            onClick={() => setStatusFilter(filter.value)}
            className={`h-8 rounded-lg px-3 text-xs font-medium transition-colors ${
              statusFilter === filter.value
                ? "bg-primary text-primary-foreground"
                : "bg-card border border-border text-muted-foreground hover:bg-muted hover:text-foreground"
            }`}
          >
            {filter.label}
          </button>
        ))}
      </div>

      {/* Table */}
      <div className="rounded-xl border border-border bg-card shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]">
        {loading ? (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : rows.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted">
              <Truck className="h-5 w-5 text-muted-foreground" />
            </div>
            <p className="mt-4 text-sm font-medium text-foreground">
              {statusFilter ? "No shipments with this status" : "No shipments yet"}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {statusFilter
                ? "Try a different filter."
                : "Ship orders to track them here."}
            </p>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border">
                    <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Order
                    </th>
                    <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Customer
                    </th>
                    <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Courier
                    </th>
                    <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      AWB / Tracking
                    </th>
                    <th className="px-4 py-3 text-center text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Status
                    </th>
                    <th className="px-4 py-3 text-right text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Cost
                    </th>
                    <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Date
                    </th>
                    <th className="px-4 py-3 text-right text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Track
                    </th>
                    <th className="px-4 py-3 text-right text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Action
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const status = statusConfig[row.shipment.status] ?? {
                      label: row.shipment.status,
                      color: "text-muted-foreground",
                      bg: "bg-muted",
                    };
                    return (
                      <tr
                        key={row.shipment.id}
                        className="group border-b border-border last:border-0 transition-colors hover:bg-muted/50"
                      >
                        <td className="px-4 py-3">
                          <p className="font-medium text-foreground font-mono text-xs">
                            #{row.orderNumber}
                          </p>
                        </td>
                        <td className="px-4 py-3">
                          <p className="text-foreground">{row.customerName}</p>
                        </td>
                        <td className="px-4 py-3">
                          <p className="text-foreground">
                            {row.shipment.courierName || "—"}
                          </p>
                          {row.shipment.aggregator && (
                            <p className="text-xs text-muted-foreground">
                              via {row.shipment.aggregator}
                            </p>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <p className="font-mono text-xs text-foreground">
                            {row.shipment.awbNumber || row.shipment.trackingNumber || "—"}
                          </p>
                        </td>
                        <td className="px-4 py-3 text-center">
                          <span
                            className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-medium ${status.bg} ${status.color}`}
                          >
                            {status.label}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums font-medium">
                          {row.shipment.shippingCost
                            ? formatCurrency(Number(row.shipment.shippingCost))
                            : "—"}
                        </td>
                        <td className="px-4 py-3 text-xs text-muted-foreground">
                          {new Date(row.shipment.createdAt).toLocaleDateString(
                            "en-IN",
                            { day: "2-digit", month: "short" }
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          {(row.shipment.awbNumber || row.shipment.trackingNumber) ? (
                            <a
                              href={getTrackingUrl(
                                row.shipment.courierName,
                                (row.shipment.awbNumber || row.shipment.trackingNumber)!
                              )}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex h-7 items-center gap-1 rounded-md border border-border px-2 text-[10px] font-semibold text-primary transition-colors hover:bg-muted"
                            >
                              <ExternalLink className="h-3 w-3" />
                              Track
                            </a>
                          ) : (
                            <span className="text-xs text-muted-foreground">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="flex items-center justify-end gap-2">
                            {row.shipment.status !== "cancelled" && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => openLabel(row.shipment.id)}
                                  disabled={busyId === row.shipment.id}
                                  className="inline-flex h-7 items-center gap-1 rounded-md border border-border px-2 text-[10px] font-semibold transition-colors hover:bg-muted disabled:opacity-50"
                                >
                                  {busyId === row.shipment.id ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <FileText className="h-3 w-3" />
                                  )}
                                  Label
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    cancelShipment(
                                      row.shipment.id,
                                      row.shipment.awbNumber || row.shipment.trackingNumber
                                    )
                                  }
                                  disabled={busyId === row.shipment.id}
                                  className="inline-flex h-7 items-center gap-1 rounded-md border border-border px-2 text-[10px] font-semibold text-red-600 transition-colors hover:bg-red-50 disabled:opacity-50"
                                >
                                  <X className="h-3 w-3" />
                                  Cancel
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {totalPages > 1 && (
              <div className="flex items-center justify-between border-t border-border px-4 py-3">
                <p className="text-xs text-muted-foreground">
                  Page {page} of {totalPages}
                </p>
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    disabled={page === 1}
                    className="flex h-8 w-8 items-center justify-center rounded-md border border-border hover:bg-muted disabled:opacity-40"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <button
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    disabled={page === totalPages}
                    className="flex h-8 w-8 items-center justify-center rounded-md border border-border hover:bg-muted disabled:opacity-40"
                  >
                    <ChevronRight className="h-4 w-4" />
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
