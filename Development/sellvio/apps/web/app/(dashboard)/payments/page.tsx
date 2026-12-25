"use client";

import { useState, useEffect, useCallback, Fragment } from "react";
import { apiCall } from "@/lib/api";
import {
  CreditCard,
  ChevronLeft,
  ChevronRight,
  Loader2,
  IndianRupee,
  AlertTriangle,
  Clock,
} from "lucide-react";
import { formatCurrency, formatNumber } from "@/lib/utils";
import { showToast } from "@/lib/toast";
import { SettlementImport } from "@/components/settlement-import";

type LineItem = {
  id: string;
  kind: string;
  label: string;
  amount: string;
  isExpected: boolean;
  source: string;
};

type Payment = {
  id: string;
  orderId: string;
  channel: string;
  expectedAmount: string;
  receivedAmount: string | null;
  discrepancy: string | null;
  discrepancyType?: string | null;
  discrepancyReasons?: string | null;
  commissionCharged: string | null;
  netPayable: string | null;
  status: string;
  settledAt: string | null;
  createdAt: string;
};

type PaymentRow = {
  payment: Payment;
  orderNumber: string;
};

type PaymentStats = {
  totalExpected: number;
  totalReceived: number;
  totalDiscrepancy: number;
  // API groups the counts; keep the shape it actually returns
  countByStatus?: {
    pending?: number;
    matched?: number;
    discrepancy?: number;
    settled?: number;
  };
};

const statusConfig: Record<string, { label: string; color: string; bg: string }> = {
  pending: { label: "Pending", color: "text-amber-700", bg: "bg-amber-50" },
  matched: { label: "Matched", color: "text-emerald-700", bg: "bg-emerald-50" },
  discrepancy: { label: "Discrepancy", color: "text-red-700", bg: "bg-red-50" },
  settled: { label: "Settled", color: "text-blue-700", bg: "bg-blue-50" },
};

// Short, plain labels. A seller reads these mid-scroll, not in a manual.
const DISCREPANCY_TYPES: Record<string, { label: string; hint: string }> = {
  return_not_received: {
    label: "Return not received",
    hint: "Charged for a return that never came back",
  },
  unauthorized_deduction: {
    label: "Unknown deduction",
    hint: "A fee that matches no known charge",
  },
  order_status_conflict: {
    label: "Status conflict",
    hint: "Sources disagree about what happened",
  },
  payment_amount_mismatch: {
    label: "Amount mismatch",
    hint: "The numbers do not add up",
  },
  unclassified: { label: "Unclassified", hint: "No specific cause found" },
};

const typeFilters = [
  { value: "", label: "All causes" },
  ...Object.entries(DISCREPANCY_TYPES).map(([value, v]) => ({
    value,
    label: v.label,
  })),
];

const statusFilters = [
  { value: "", label: "All" },
  { value: "pending", label: "Pending" },
  { value: "matched", label: "Matched" },
  { value: "discrepancy", label: "Discrepancy" },
  { value: "settled", label: "Settled" },
];

const channelColors: Record<string, string> = {
  shopify: "text-[#96bf48]",
  amazon: "text-[#ff9900]",
  flipkart: "text-[#2874f0]",
  meesho: "text-[#e4458b]",
  ondc: "text-[#1a73e8]",
  manual: "text-muted-foreground",
};

export default function PaymentsPage() {
  const [rows, setRows] = useState<PaymentRow[]>([]);
  const [, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [statusFilter, setStatusFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [stats, setStats] = useState<PaymentStats | null>(null);
  const [statsLoading, setStatsLoading] = useState(true);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [lineItems, setLineItems] = useState<Record<string, LineItem[]>>({});
  const [lineItemsLoading, setLineItemsLoading] = useState(false);

  // The itemised breakdown is the point of reconciliation: "short by 40" is
  // noise until you can see which fee did it. Loaded on demand, cached per row.
  const toggleBreakdown = useCallback(
    async (paymentId: string) => {
      if (expandedId === paymentId) {
        setExpandedId(null);
        return;
      }
      setExpandedId(paymentId);
      if (lineItems[paymentId]) return;

      setLineItemsLoading(true);
      try {
        const params = new URLSearchParams();
        params.set("input", JSON.stringify({ paymentId }));
        const data = await apiCall<{ items: LineItem[] }>(
          `payments.lineItems?${params}`
        );
        setLineItems((prev) => ({ ...prev, [paymentId]: data?.items ?? [] }));
      } catch {
        setLineItems((prev) => ({ ...prev, [paymentId]: [] }));
      } finally {
        setLineItemsLoading(false);
      }
    },
    [expandedId, lineItems]
  );

  const fetchPayments = useCallback(async () => {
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
            discrepancyType: typeFilter || undefined,
          },
        })
      );
      const data = await apiCall(`payments.list?${params}`);
      if (data?.json) {
        setRows(data.json.data);
        setTotal(data.json.total);
        setTotalPages(data.json.totalPages);
      }
    } catch {
      showToast("Failed to load payments", "error");
      setRows([]);
    }
    setLoading(false);
  }, [page, statusFilter, typeFilter]);

  const fetchStats = useCallback(async () => {
    setStatsLoading(true);
    try {
      const params = new URLSearchParams();
      params.set("input", JSON.stringify({}));
      const data = await apiCall(`payments.stats?${params}`);
      if (data?.json) {
        setStats(data.json);
      }
    } catch {
      showToast("Failed to load payment stats", "error");
      setStats(null);
    }
    setStatsLoading(false);
  }, []);

  useEffect(() => {
    fetchPayments();
  }, [fetchPayments]);

  useEffect(() => {
    fetchStats();
  }, [fetchStats]);

  useEffect(() => {
    setPage(1);
  }, [statusFilter, typeFilter]);

  const statCards = stats
    ? [
        {
          label: "Total Expected",
          value: formatCurrency(stats.totalExpected),
          icon: IndianRupee,
          iconColor: "text-blue-600",
          iconBg: "bg-blue-50",
        },
        {
          label: "Total Received",
          value: formatCurrency(stats.totalReceived),
          icon: IndianRupee,
          iconColor: "text-emerald-600",
          iconBg: "bg-emerald-50",
        },
        {
          label: "Discrepancy",
          value: formatCurrency(Math.abs(stats.totalDiscrepancy)),
          icon: AlertTriangle,
          iconColor: "text-red-600",
          iconBg: "bg-red-50",
          negative: stats.totalDiscrepancy < 0,
        },
        {
          label: "Pending",
          value: formatNumber(stats.countByStatus?.pending ?? 0),
          icon: Clock,
          iconColor: "text-amber-600",
          iconBg: "bg-amber-50",
        },
      ]
    : [];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-foreground">Payments</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Payment reconciliation across channels
          </p>
        </div>
        <SettlementImport
          onImported={() => {
            void fetchPayments();
            void fetchStats();
          }}
        />
      </div>

      {/* Stats Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {statsLoading
          ? Array.from({ length: 4 }).map((_, i) => (
              <div
                key={i}
                className="rounded-xl border border-border bg-card p-4 shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]"
              >
                <div className="flex items-center gap-3">
                  <div className="h-9 w-9 animate-pulse rounded-lg bg-muted" />
                  <div className="space-y-1.5">
                    <div className="h-3 w-20 animate-pulse rounded bg-muted" />
                    <div className="h-5 w-24 animate-pulse rounded bg-muted" />
                  </div>
                </div>
              </div>
            ))
          : statCards.map((card) => (
              <div
                key={card.label}
                className="rounded-xl border border-border bg-card p-4 shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]"
              >
                <div className="flex items-center gap-3">
                  <div
                    className={`flex h-9 w-9 items-center justify-center rounded-lg ${card.iconBg}`}
                  >
                    <card.icon className={`h-4 w-4 ${card.iconColor}`} />
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">{card.label}</p>
                    <p
                      className={`text-base font-semibold tabular-nums ${
                        card.negative ? "text-red-600" : "text-foreground"
                      }`}
                    >
                      {card.negative ? "-" : ""}
                      {card.value}
                    </p>
                  </div>
                </div>
              </div>
            ))}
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

      {statusFilter === "discrepancy" && (
        <div className="flex flex-wrap items-center gap-2">
          {typeFilters.map((filter) => (
            <button
              key={filter.value}
              onClick={() => setTypeFilter(filter.value)}
              className={`h-7 rounded-md px-2.5 text-[11px] font-medium transition-colors ${
                typeFilter === filter.value
                  ? "bg-foreground text-background"
                  : "border border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground"
              }`}
            >
              {filter.label}
            </button>
          ))}
        </div>
      )}

      {/* Table */}
      <div className="rounded-xl border border-border bg-card shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]">
        {loading ? (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : rows.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted">
              <CreditCard className="h-5 w-5 text-muted-foreground" />
            </div>
            <p className="mt-4 text-sm font-medium text-foreground">
              {statusFilter
                ? "No payments with this status"
                : "No payment records yet"}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {statusFilter
                ? "Try a different filter."
                : "Payment records from channels will appear here."}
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
                    <th className="px-4 py-3 text-right text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Expected
                    </th>
                    <th className="px-4 py-3 text-right text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Received
                    </th>
                    <th className="px-4 py-3 text-right text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Commission
                    </th>
                    <th className="px-4 py-3 text-right text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Net Payable
                    </th>
                    <th className="px-4 py-3 text-center text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Status
                    </th>
                    <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Date
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const status = statusConfig[row.payment.status] ?? {
                      label: row.payment.status,
                      color: "text-muted-foreground",
                      bg: "bg-muted",
                    };
                    const discrepancyVal = row.payment.discrepancy
                      ? Number(row.payment.discrepancy)
                      : 0;
                    const hasNegativeDiscrepancy = discrepancyVal < 0;
                    return (
                      <Fragment key={row.payment.id}>
                      <tr
                        onClick={() => void toggleBreakdown(row.payment.id)}
                        className="group cursor-pointer border-b border-border last:border-0 transition-colors hover:bg-muted/50"
                      >
                        <td className="px-4 py-3">
                          <p className="font-medium text-foreground font-mono text-xs">
                            #{row.orderNumber}
                          </p>
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`text-xs font-medium capitalize ${
                              channelColors[row.payment.channel] || "text-muted-foreground"
                            }`}
                          >
                            {row.payment.channel}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums font-medium">
                          {formatCurrency(Number(row.payment.expectedAmount))}
                        </td>
                        <td
                          className={`px-4 py-3 text-right tabular-nums font-medium ${
                            hasNegativeDiscrepancy ? "" : ""
                          }`}
                        >
                          {row.payment.receivedAmount
                            ? formatCurrency(Number(row.payment.receivedAmount))
                            : "—"}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums text-muted-foreground">
                          {row.payment.commissionCharged
                            ? formatCurrency(Number(row.payment.commissionCharged))
                            : "—"}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums font-medium">
                          {row.payment.netPayable
                            ? formatCurrency(Number(row.payment.netPayable))
                            : "—"}
                        </td>
                        <td className="px-4 py-3 text-center">
                          <span
                            className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-medium ${status.bg} ${status.color}`}
                          >
                            {status.label}
                          </span>
                          {row.payment.discrepancyType && (
                            <span
                              className="mt-1 block text-[10px] text-muted-foreground"
                              title={
                                DISCREPANCY_TYPES[row.payment.discrepancyType]
                                  ?.hint
                              }
                            >
                              {DISCREPANCY_TYPES[row.payment.discrepancyType]
                                ?.label ?? row.payment.discrepancyType}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-xs text-muted-foreground">
                          {new Date(row.payment.createdAt).toLocaleDateString(
                            "en-IN",
                            { day: "2-digit", month: "short" }
                          )}
                        </td>
                      </tr>

                      {expandedId === row.payment.id && (
                        <tr className="border-b border-border bg-muted/30">
                          <td colSpan={8} className="px-4 py-3">
                            {row.payment.discrepancyReasons && (
                              <div className="mb-3 rounded-md border border-border bg-card p-3">
                                <p className="text-[11px] font-semibold text-foreground">
                                  {DISCREPANCY_TYPES[
                                    row.payment.discrepancyType ?? ""
                                  ]?.label ?? "Why this is flagged"}
                                </p>
                                <div className="mt-1 space-y-0.5">
                                  {row.payment.discrepancyReasons
                                    .split("\n")
                                    .map((line, i) => (
                                      <p
                                        key={i}
                                        className={`text-[11px] leading-relaxed ${
                                          line.startsWith("  ")
                                            ? "pl-3 text-muted-foreground"
                                            : "text-foreground"
                                        }`}
                                      >
                                        {line.trim()}
                                      </p>
                                    ))}
                                </div>
                              </div>
                            )}
                            {lineItemsLoading && !lineItems[row.payment.id] ? (
                              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                Loading breakdown...
                              </div>
                            ) : (lineItems[row.payment.id] ?? []).length === 0 ? (
                              <p className="text-xs text-muted-foreground">
                                No itemised breakdown. Import the settlement
                                report for this channel to see every fee.
                              </p>
                            ) : (
                              <div className="space-y-1">
                                {(lineItems[row.payment.id] ?? []).map((li) => (
                                  <div
                                    key={li.id}
                                    className="flex items-center justify-between gap-4 text-xs"
                                  >
                                    <span className="flex items-center gap-2">
                                      {!li.isExpected && (
                                        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                                      )}
                                      <span
                                        className={
                                          li.isExpected
                                            ? "text-muted-foreground"
                                            : "font-medium text-foreground"
                                        }
                                      >
                                        {li.label}
                                      </span>
                                      <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] uppercase tracking-[0.05em] text-muted-foreground">
                                        {li.kind.replace("_", " ")}
                                      </span>
                                    </span>
                                    <span
                                      className={`tabular-nums font-medium ${
                                        Number(li.amount) < 0
                                          ? "text-foreground"
                                          : "text-green-700 dark:text-green-500"
                                      }`}
                                    >
                                      {formatCurrency(Number(li.amount))}
                                    </span>
                                  </div>
                                ))}
                                {(lineItems[row.payment.id] ?? []).some(
                                  (li) => !li.isExpected
                                ) && (
                                  <p className="pt-2 text-[11px] text-amber-700 dark:text-amber-500">
                                    Flagged fees are ones Sellvio could not match
                                    to a known charge. Worth checking against your
                                    rate card.
                                  </p>
                                )}
                              </div>
                            )}
                          </td>
                        </tr>
                      )}
                      </Fragment>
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
