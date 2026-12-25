"use client";

import { useEffect, useState } from "react";
import { getApiUrl } from "@/lib/api";
import {
  Users,
  Loader2,
  ChevronRight,
  ArrowLeft,
  Mail,
  Phone,
} from "lucide-react";
import { formatCurrency, formatNumber } from "@/lib/utils";
import { showToast } from "@/lib/toast";

const API_URL = getApiUrl();

async function apiCall(path: string, params?: Record<string, unknown>) {
  const searchParams = new URLSearchParams();
  searchParams.set("input", JSON.stringify(params ?? {}));
  const res = await fetch(`${API_URL}/api/trpc/${path}?${searchParams}`, {
    credentials: "include",
  });
  const json = await res.json();
  return json.result?.data?.json ?? json.result?.data;
}

interface Vendor {
  supplierName: string;
  supplierEmail: string | null;
  supplierPhone: string | null;
  totalOrders: number;
  totalAmount: string;
  lastOrderDate: string;
}

interface PurchaseOrder {
  id: string;
  poNumber: string;
  status: string;
  totalAmount: string;
  expectedDate: string | null;
  receivedAt: string | null;
  createdAt: string;
  notes: string | null;
}

const CARD_SHADOW =
  "shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]";

const STATUS_COLORS: Record<string, string> = {
  draft: "bg-gray-100 text-gray-700",
  sent: "bg-blue-50 text-blue-700",
  partially_received: "bg-yellow-50 text-yellow-700",
  received: "bg-emerald-50 text-emerald-700",
  cancelled: "bg-red-50 text-red-700",
};

function formatDate(dateStr: string | null): string {
  if (!dateStr) return "-";
  return new Date(dateStr).toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function formatStatus(status: string): string {
  return status
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export default function VendorsPage() {
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedVendor, setSelectedVendor] = useState<string | null>(null);
  const [poHistory, setPoHistory] = useState<PurchaseOrder[]>([]);
  const [poLoading, setPoLoading] = useState(false);

  useEffect(() => {
    async function fetchVendors() {
      try {
        const data = await apiCall("purchaseOrders.vendors");
        setVendors(data ?? []);
      } catch {
        showToast("Failed to load vendors", "error");
        setVendors([]);
      } finally {
        setLoading(false);
      }
    }
    fetchVendors();
  }, []);

  const handleVendorClick = async (supplierName: string) => {
    setSelectedVendor(supplierName);
    setPoLoading(true);
    try {
      const data = await apiCall("purchaseOrders.vendorHistory", {
        supplierName,
      });
      setPoHistory(data ?? []);
    } catch {
      showToast("Failed to load vendor history", "error");
      setPoHistory([]);
    } finally {
      setPoLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-8">
        <div>
          <h1 className="text-xl font-semibold text-foreground">Vendors</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Manage your suppliers and purchase order history.
          </p>
        </div>
        <div className="flex items-center justify-center py-24">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      </div>
    );
  }

  // Vendor detail view
  if (selectedVendor) {
    const vendor = vendors.find((v) => v.supplierName === selectedVendor);
    return (
      <div className="space-y-6">
        <div className="flex items-center gap-3">
          <button
            onClick={() => {
              setSelectedVendor(null);
              setPoHistory([]);
            }}
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground transition-all duration-100 hover:text-foreground"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div>
            <h1 className="text-xl font-semibold text-foreground">
              {selectedVendor}
            </h1>
            <div className="mt-0.5 flex items-center gap-4 text-xs text-muted-foreground">
              {vendor?.supplierEmail && (
                <span className="flex items-center gap-1">
                  <Mail className="h-3 w-3" />
                  {vendor.supplierEmail}
                </span>
              )}
              {vendor?.supplierPhone && (
                <span className="flex items-center gap-1">
                  <Phone className="h-3 w-3" />
                  {vendor.supplierPhone}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Vendor summary cards */}
        {vendor && (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div
              className={`rounded-xl border border-border bg-card p-5 ${CARD_SHADOW}`}
            >
              <p className="text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                Total POs
              </p>
              <p className="mt-2 text-2xl font-semibold tabular-nums">
                {formatNumber(vendor.totalOrders)}
              </p>
            </div>
            <div
              className={`rounded-xl border border-border bg-card p-5 ${CARD_SHADOW}`}
            >
              <p className="text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                Total Amount
              </p>
              <p className="mt-2 text-2xl font-semibold tabular-nums">
                {formatCurrency(parseFloat(vendor.totalAmount))}
              </p>
            </div>
            <div
              className={`rounded-xl border border-border bg-card p-5 ${CARD_SHADOW}`}
            >
              <p className="text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                Last PO Date
              </p>
              <p className="mt-2 text-2xl font-semibold">
                {formatDate(vendor.lastOrderDate)}
              </p>
            </div>
          </div>
        )}

        {/* PO history table */}
        <div
          className={`rounded-xl border border-border bg-card ${CARD_SHADOW}`}
        >
          <div className="border-b border-border px-6 py-4">
            <h2 className="text-sm font-semibold text-foreground">
              Purchase Order History
            </h2>
          </div>
          {poLoading ? (
            <div className="flex items-center justify-center py-16">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          ) : poHistory.length === 0 ? (
            <div className="px-6 py-16 text-center text-sm text-muted-foreground">
              No purchase orders found.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-border text-left">
                    <th className="px-6 py-3 text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      PO Number
                    </th>
                    <th className="px-6 py-3 text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Status
                    </th>
                    <th className="px-6 py-3 text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Amount
                    </th>
                    <th className="px-6 py-3 text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Expected
                    </th>
                    <th className="px-6 py-3 text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Received
                    </th>
                    <th className="px-6 py-3 text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Created
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {poHistory.map((po) => (
                    <tr
                      key={po.id}
                      className="border-b border-border last:border-0 hover:bg-muted/50"
                    >
                      <td className="px-6 py-3.5 text-sm font-medium tabular-nums text-foreground">
                        {po.poNumber}
                      </td>
                      <td className="px-6 py-3.5">
                        <span
                          className={`inline-flex rounded-md px-2 py-0.5 text-[10px] font-semibold ${
                            STATUS_COLORS[po.status] || "bg-gray-100 text-gray-700"
                          }`}
                        >
                          {formatStatus(po.status)}
                        </span>
                      </td>
                      <td className="px-6 py-3.5 text-sm tabular-nums text-foreground">
                        {formatCurrency(parseFloat(po.totalAmount))}
                      </td>
                      <td className="px-6 py-3.5 text-sm text-muted-foreground">
                        {formatDate(po.expectedDate)}
                      </td>
                      <td className="px-6 py-3.5 text-sm text-muted-foreground">
                        {formatDate(po.receivedAt)}
                      </td>
                      <td className="px-6 py-3.5 text-sm text-muted-foreground">
                        {formatDate(po.createdAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    );
  }

  // Vendor list view
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-foreground">Vendors</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Manage your suppliers and purchase order history.
        </p>
      </div>

      {vendors.length === 0 ? (
        <div
          className={`rounded-xl border border-border bg-card p-16 text-center ${CARD_SHADOW}`}
        >
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-muted">
            <Users className="h-6 w-6 text-muted-foreground" />
          </div>
          <h3 className="mt-4 text-sm font-semibold text-foreground">
            No vendors yet
          </h3>
          <p className="mt-1 text-sm text-muted-foreground">
            Vendors will appear here once you create purchase orders.
          </p>
        </div>
      ) : (
        <div
          className={`rounded-xl border border-border bg-card ${CARD_SHADOW}`}
        >
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="border-b border-border text-left">
                  <th className="px-6 py-3 text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                    Supplier Name
                  </th>
                  <th className="px-6 py-3 text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                    Email
                  </th>
                  <th className="px-6 py-3 text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                    Phone
                  </th>
                  <th className="px-6 py-3 text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                    Total POs
                  </th>
                  <th className="px-6 py-3 text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                    Total Amount
                  </th>
                  <th className="px-6 py-3 text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                    Last PO Date
                  </th>
                  <th className="w-10 px-6 py-3" />
                </tr>
              </thead>
              <tbody>
                {vendors.map((vendor) => (
                  <tr
                    key={vendor.supplierName}
                    onClick={() => handleVendorClick(vendor.supplierName)}
                    className="cursor-pointer border-b border-border last:border-0 transition-all duration-100 hover:bg-muted/50"
                  >
                    <td className="px-6 py-3.5 text-sm font-medium text-foreground">
                      {vendor.supplierName}
                    </td>
                    <td className="px-6 py-3.5 text-sm text-muted-foreground">
                      {vendor.supplierEmail || "-"}
                    </td>
                    <td className="px-6 py-3.5 text-sm text-muted-foreground">
                      {vendor.supplierPhone || "-"}
                    </td>
                    <td className="px-6 py-3.5 text-sm tabular-nums text-foreground">
                      {formatNumber(vendor.totalOrders)}
                    </td>
                    <td className="px-6 py-3.5 text-sm tabular-nums text-foreground">
                      {formatCurrency(parseFloat(vendor.totalAmount))}
                    </td>
                    <td className="px-6 py-3.5 text-sm text-muted-foreground">
                      {formatDate(vendor.lastOrderDate)}
                    </td>
                    <td className="px-6 py-3.5">
                      <ChevronRight className="h-4 w-4 text-muted-foreground" />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
