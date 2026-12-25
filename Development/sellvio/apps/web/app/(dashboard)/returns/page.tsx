"use client";

import { useState, useEffect, useCallback } from "react";
import { apiCall } from "@/lib/api";
import {
  RotateCcw,
  ChevronLeft,
  ChevronRight,
  Loader2,
  PackagePlus,
} from "lucide-react";
import { formatCurrency } from "@/lib/utils";
import { showToast } from "@/lib/toast";
import { ReturnRecovery } from "@/components/return-recovery";

type ReturnRecord = {
  id: string;
  orderId: string;
  channel: string;
  reason: string;
  reasonDetail: string | null;
  status: string;
  refundAmount: string | null;
  restockedAt: string | null;
  restockCondition: string | null;
  createdAt: string;
};

type ReturnRow = {
  returnRecord: ReturnRecord;
  orderNumber: string;
};

const statusConfig: Record<string, { label: string; color: string; bg: string }> = {
  requested: { label: "Requested", color: "text-amber-700", bg: "bg-amber-50" },
  approved: { label: "Approved", color: "text-blue-700", bg: "bg-blue-50" },
  rejected: { label: "Rejected", color: "text-red-700", bg: "bg-red-50" },
  pickup_scheduled: { label: "Pickup Scheduled", color: "text-sky-700", bg: "bg-sky-50" },
  picked_up: { label: "Picked Up", color: "text-sky-700", bg: "bg-sky-50" },
  received: { label: "Received", color: "text-indigo-700", bg: "bg-indigo-50" },
  inspected: { label: "Inspected", color: "text-indigo-700", bg: "bg-indigo-50" },
  refund_initiated: { label: "Refund Initiated", color: "text-emerald-700", bg: "bg-emerald-50" },
  refund_completed: { label: "Refund Completed", color: "text-emerald-700", bg: "bg-emerald-50" },
  closed: { label: "Closed", color: "text-muted-foreground", bg: "bg-muted" },
};

const reasonLabels: Record<string, string> = {
  damaged: "Damaged",
  wrong_item: "Wrong Item",
  not_as_described: "Not as Described",
  size_issue: "Size Issue",
  quality_issue: "Quality Issue",
  changed_mind: "Changed Mind",
  other: "Other",
};

const statusFilters = [
  { value: "", label: "All" },
  { value: "requested", label: "Requested" },
  { value: "approved", label: "Approved" },
  { value: "received", label: "Received" },
  { value: "refund_completed", label: "Refund Completed" },
];

// Stock can only come back once the parcel has.
const GOODS_BACK = new Set([
  "received",
  "inspected",
  "refund_initiated",
  "refund_completed",
  "closed",
]);

const nextStatusMap: Record<string, { status: string; label: string }> = {
  requested: { status: "approved", label: "Approve" },
  approved: { status: "pickup_scheduled", label: "Schedule Pickup" },
  pickup_scheduled: { status: "picked_up", label: "Mark Picked Up" },
  picked_up: { status: "received", label: "Mark Received" },
  received: { status: "inspected", label: "Mark Inspected" },
  inspected: { status: "refund_initiated", label: "Initiate Refund" },
  refund_initiated: { status: "refund_completed", label: "Complete Refund" },
};

const channelColors: Record<string, string> = {
  shopify: "text-[#96bf48]",
  amazon: "text-[#ff9900]",
  flipkart: "text-[#2874f0]",
  meesho: "text-[#e4458b]",
  ondc: "text-[#1a73e8]",
  manual: "text-muted-foreground",
};

export default function ReturnsPage() {
  const [rows, setRows] = useState<ReturnRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [statusFilter, setStatusFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [updatingId, setUpdatingId] = useState<string | null>(null);

  const fetchReturns = useCallback(async () => {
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
      const data = await apiCall(`returns.list?${params}`);
      if (data?.json) {
        setRows(data.json.data);
        setTotal(data.json.total);
        setTotalPages(data.json.totalPages);
      }
    } catch {
      showToast("Failed to load returns", "error");
      setRows([]);
    }
    setLoading(false);
  }, [page, statusFilter]);

  useEffect(() => {
    fetchReturns();
  }, [fetchReturns]);

  useEffect(() => {
    setPage(1);
  }, [statusFilter]);

  const updateStatus = async (returnId: string, newStatus: string) => {
    setUpdatingId(returnId);
    try {
      await apiCall("returns.updateStatus", {
        method: "POST",
        body: JSON.stringify({ id: returnId, status: newStatus }),
      });
      fetchReturns();
    } catch {
      showToast("Failed to update return status", "error");
    }
    setUpdatingId(null);
  };

  // Goods coming back only re-enter stock when someone confirms the condition.
  // Until this existed, every return left system stock lower than real stock.
  const restock = async (returnId: string) => {
    const resellable = window.confirm(
      "Is this item resellable?\n\nOK — back into sellable stock.\nCancel — into damaged stock, kept off sale."
    );
    setUpdatingId(returnId);
    try {
      const data = await apiCall("returns.restock", {
        method: "POST",
        body: JSON.stringify({
          id: returnId,
          condition: resellable ? "good" : "bad",
        }),
      });
      const res = data?.json;
      const skipped = res?.skipped?.length ?? 0;
      showToast(
        `${res?.restocked ?? 0} unit(s) put back${skipped ? `, ${skipped} skipped — not linked to a stocked product` : ""}`,
        "success"
      );
      fetchReturns();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Could not restock", "error");
    }
    setUpdatingId(null);
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-xl font-semibold text-foreground">Returns</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {total} return{total !== 1 ? "s" : ""} across all channels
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
        <ReturnRecovery />

      {loading ? (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : rows.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted">
              <RotateCcw className="h-5 w-5 text-muted-foreground" />
            </div>
            <p className="mt-4 text-sm font-medium text-foreground">
              {statusFilter ? "No returns with this status" : "No returns yet"}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {statusFilter
                ? "Try a different filter."
                : "Return requests will appear here."}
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
                      Channel
                    </th>
                    <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Reason
                    </th>
                    <th className="px-4 py-3 text-center text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Status
                    </th>
                    <th className="px-4 py-3 text-right text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Refund Amount
                    </th>
                    <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Date
                    </th>
                    <th className="w-40 px-4 py-3" />
                    <th className="w-32 px-4 py-3 text-right text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Stock
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const status = statusConfig[row.returnRecord.status] ?? {
                      label: row.returnRecord.status,
                      color: "text-muted-foreground",
                      bg: "bg-muted",
                    };
                    const next = nextStatusMap[row.returnRecord.status];
                    return (
                      <tr
                        key={row.returnRecord.id}
                        className="group border-b border-border last:border-0 transition-colors hover:bg-muted/50"
                      >
                        <td className="px-4 py-3">
                          <p className="font-medium text-foreground font-mono text-xs">
                            #{row.orderNumber}
                          </p>
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`text-xs font-medium capitalize ${
                              channelColors[row.returnRecord.channel] || "text-muted-foreground"
                            }`}
                          >
                            {row.returnRecord.channel}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <p className="text-foreground">
                            {reasonLabels[row.returnRecord.reason] || row.returnRecord.reason}
                          </p>
                          {row.returnRecord.reasonDetail && (
                            <p className="text-xs text-muted-foreground line-clamp-1">
                              {row.returnRecord.reasonDetail}
                            </p>
                          )}
                        </td>
                        <td className="px-4 py-3 text-center">
                          <span
                            className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-medium ${status.bg} ${status.color}`}
                          >
                            {status.label}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums font-medium">
                          {row.returnRecord.refundAmount
                            ? formatCurrency(Number(row.returnRecord.refundAmount))
                            : "—"}
                        </td>
                        <td className="px-4 py-3 text-xs text-muted-foreground">
                          {new Date(row.returnRecord.createdAt).toLocaleDateString(
                            "en-IN",
                            { day: "2-digit", month: "short" }
                          )}
                        </td>
                        <td className="px-4 py-3">
                          {next && (
                            <button
                              onClick={() =>
                                updateStatus(row.returnRecord.id, next.status)
                              }
                              disabled={updatingId === row.returnRecord.id}
                              className="flex h-7 items-center gap-1 rounded-md bg-primary/10 px-2.5 text-[11px] font-medium text-primary transition-colors hover:bg-primary/20 disabled:opacity-50"
                            >
                              {updatingId === row.returnRecord.id ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : null}
                              {next.label}
                            </button>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          {row.returnRecord.restockedAt ? (
                            <span className="text-[11px] text-muted-foreground">
                              Back in stock
                              {row.returnRecord.restockCondition === "bad"
                                ? " (damaged)"
                                : ""}
                            </span>
                          ) : GOODS_BACK.has(row.returnRecord.status) ? (
                            <button
                              onClick={() => restock(row.returnRecord.id)}
                              disabled={updatingId === row.returnRecord.id}
                              className="inline-flex h-7 items-center gap-1 rounded-md border border-border px-2.5 text-[11px] font-medium transition-colors hover:bg-muted disabled:opacity-50"
                            >
                              <PackagePlus className="h-3 w-3" />
                              Restock
                            </button>
                          ) : (
                            <span className="text-[11px] text-muted-foreground">—</span>
                          )}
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
