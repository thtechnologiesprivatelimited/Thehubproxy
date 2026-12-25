"use client";

import { useState, useEffect, useCallback } from "react";
import { apiCall } from "@/lib/api";
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Phone,
  CalendarClock,
  CheckCircle2,
  RotateCcw,
  Truck,
} from "lucide-react";
import { showToast } from "@/lib/toast";

type NdrRecord = {
  ndr: {
    id: string;
    orderId: string;
    status: string;
    reason: string;
    reasonDetail: string | null;
    contactAttempts: number;
    lastContactAt: string | null;
    customerResponse: string | null;
    reattemptDate: string | null;
    reattemptScheduledAt: string | null;
    resolvedAt: string | null;
    resolution: string | null;
    createdAt: string;
    updatedAt: string;
  };
  orderNumber: string;
  customerName: string;
  customerPhone: string | null;
};

const statusFilterTabs = [
  { value: "", label: "All" },
  { value: "failed_delivery", label: "Failed Delivery" },
  { value: "customer_contacted", label: "Customer Contacted" },
  { value: "reattempt_scheduled", label: "Reattempt Scheduled" },
  { value: "rto_initiated", label: "RTO" },
];

function getStatusTag(status: string): { label: string; className: string } {
  switch (status) {
    case "failed_delivery":
      return { label: "Failed Delivery", className: "bg-[#fef2f2] text-[#991b1b]" };
    case "customer_contacted":
      return { label: "Contacted", className: "bg-[#fef9c3] text-[#854d0e]" };
    case "reattempt_scheduled":
      return { label: "Reattempt Scheduled", className: "bg-[#dbeafe] text-[#1e40af]" };
    case "reattempt_success":
      return { label: "Reattempt Success", className: "bg-[#d1fae5] text-[#065f46]" };
    case "rto_initiated":
      return { label: "RTO Initiated", className: "bg-[#ffedd5] text-[#9a3412]" };
    case "rto_delivered":
      return { label: "RTO Delivered", className: "bg-[#f3f4f6] text-[#6b7280]" };
    case "resolved":
      return { label: "Resolved", className: "bg-[#d1fae5] text-[#065f46]" };
    default:
      return { label: status, className: "bg-[#f3f4f6] text-[#6b7280]" };
  }
}

function getReasonLabel(reason: string): string {
  switch (reason) {
    case "customer_unavailable":
      return "Customer Unavailable";
    case "incorrect_address":
      return "Incorrect Address";
    case "refused_delivery":
      return "Refused Delivery";
    case "phone_unreachable":
      return "Phone Unreachable";
    case "out_of_delivery_area":
      return "Out of Delivery Area";
    case "address_incomplete":
      return "Address Incomplete";
    case "other":
      return "Other";
    default:
      return reason;
  }
}

/**
 * A parcel usually turns around after the second or third failed attempt, so a
 * seller has roughly 48 hours from the first failure to act. This turns the
 * age of an NDR into the thing they actually need to see: time left.
 */
function windowLeft(createdAt: string): { label: string; className: string } {
  const hoursGone = (Date.now() - new Date(createdAt).getTime()) / 36e5;
  const left = 48 - hoursGone;
  if (left <= 0) return { label: "Overdue", className: "bg-[#fef2f2] text-[#991b1b]" };
  if (left <= 12) return { label: `${Math.ceil(left)}h left`, className: "bg-[#fef2f2] text-[#991b1b]" };
  if (left <= 24) return { label: `${Math.ceil(left)}h left`, className: "bg-[#fffbeb] text-[#854d0e]" };
  return { label: `${Math.ceil(left)}h left`, className: "bg-[#f0fdf4] text-[#15803d]" };
}

export default function NdrPage() {
  const [records, setRecords] = useState<NdrRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [statusFilter, setStatusFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [reattemptDateInput, setReattemptDateInput] = useState<string | null>(null);
  const [reattemptNdrId, setReattemptNdrId] = useState<string | null>(null);

  // Stats
  const [stats, setStats] = useState({
    total: 0,
    pending: 0,
    reattemptScheduled: 0,
    resolved: 0,
  });

  const fetchNdrs = useCallback(async () => {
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
      const data = await apiCall(`cod.ndrList?${params}`);
      if (data?.json) {
        setRecords(data.json.data);
        setTotal(data.json.total);
        setTotalPages(data.json.totalPages);
      }
    } catch {
      showToast("Failed to load NDR records", "error");
      setRecords([]);
    }
    setLoading(false);
  }, [page, statusFilter]);

  const fetchStats = useCallback(async () => {
    try {
      // Fetch counts for each status to build stats
      const statuses = ["", "failed_delivery", "reattempt_scheduled", "reattempt_success", "resolved"];
      const results = await Promise.all(
        statuses.map((s) => {
          const params = new URLSearchParams();
          params.set(
            "input",
            JSON.stringify({
              json: { page: 1, pageSize: 1, status: s || undefined },
            })
          );
          return apiCall(`cod.ndrList?${params}`);
        })
      );

      setStats({
        total: results[0]?.json?.total ?? 0,
        pending: results[1]?.json?.total ?? 0,
        reattemptScheduled: results[2]?.json?.total ?? 0,
        resolved: (results[3]?.json?.total ?? 0) + (results[4]?.json?.total ?? 0),
      });
    } catch {
      showToast("Failed to load NDR stats", "error");
    }
  }, []);

  useEffect(() => {
    fetchNdrs();
  }, [fetchNdrs]);

  useEffect(() => {
    fetchStats();
  }, [fetchStats]);

  useEffect(() => {
    setPage(1);
  }, [statusFilter]);

  const updateNdr = async (
    ndrId: string,
    status: string,
    extra?: { reattemptDate?: string; resolution?: string }
  ) => {
    setUpdatingId(ndrId);
    try {
      await apiCall("cod.updateNdr", {
        method: "POST",
        body: JSON.stringify({
          json: {
            ndrId,
            status,
            ...extra,
          },
        }),
      });
      fetchNdrs();
      fetchStats();
    } catch {
      showToast("Failed to update NDR status", "error");
    }
    setUpdatingId(null);
  };

  const handleScheduleReattempt = (ndrId: string) => {
    if (reattemptNdrId === ndrId && reattemptDateInput) {
      // Submit the reattempt
      updateNdr(ndrId, "reattempt_scheduled", {
        reattemptDate: reattemptDateInput,
      });
      setReattemptNdrId(null);
      setReattemptDateInput(null);
    } else {
      // Show the date picker
      setReattemptNdrId(ndrId);
      setReattemptDateInput("");
    }
  };

  const formatDate = (dateStr: string | null) => {
    if (!dateStr) return "--";
    const d = new Date(dateStr);
    return d.toLocaleDateString("en-IN", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    });
  };

  const statCards = [
    { label: "Total NDRs", value: stats.total, className: "text-foreground" },
    { label: "Pending", value: stats.pending, className: "text-[#991b1b]" },
    { label: "Reattempt Scheduled", value: stats.reattemptScheduled, className: "text-[#1e40af]" },
    { label: "Resolved", value: stats.resolved, className: "text-[#065f46]" },
  ];

  return (
    <div>
      {/* Header */}
      <div className="mb-4">
        <h1 className="text-base font-bold text-foreground">NDR Management</h1>
        <p className="mt-0.5 text-xs text-text4">
          Failed deliveries picked up from your courier, newest first. Act in your courier panel, then log what you did here.
        </p>
      </div>

      {/* Stats Bar */}
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        {statCards.map((card) => (
          <div
            key={card.label}
            className="rounded-xl border border-border bg-card px-4 py-3"
          >
            <p className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
              {card.label}
            </p>
            <p
              className={`mt-1 text-lg font-bold ${card.className}`}
              style={{ fontVariantNumeric: "tabular-nums" }}
            >
              {card.value}
            </p>
          </div>
        ))}
      </div>

      {/* Table Wrapper */}
      <div className="rounded-xl border border-border bg-card overflow-hidden">
        {/* Filter Tabs */}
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
        </div>

        {/* Table */}
        {loading ? (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="h-5 w-5 animate-spin text-text4" />
          </div>
        ) : records.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-background">
              <AlertTriangle className="h-5 w-5 text-text4" />
            </div>
            <p className="mt-4 text-[13px] font-semibold text-foreground">
              {statusFilter ? "No NDRs with this status" : "No NDR records yet"}
            </p>
            <p className="mt-1 text-[10px] text-text4">
              {statusFilter
                ? "Try a different filter."
                : "Failed delivery reports will appear here."}
            </p>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse">
                <thead>
                  <tr>
                    <th className="border-b border-border bg-background px-4 py-2 text-left text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                      Order
                    </th>
                    <th className="border-b border-border bg-background px-4 py-2 text-left text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                      Customer
                    </th>
                    <th className="border-b border-border bg-background px-4 py-2 text-left text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                      Reason
                    </th>
                    <th className="border-b border-border bg-background px-4 py-2 text-left text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                      Time Left
                    </th>
                    <th className="border-b border-border bg-background px-4 py-2 text-center text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                      Attempts
                    </th>
                    <th className="border-b border-border bg-background px-4 py-2 text-left text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                      Status
                    </th>
                    <th className="border-b border-border bg-background px-4 py-2 text-left text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                      Reattempt Date
                    </th>
                    <th className="border-b border-border bg-background px-4 py-2" />
                  </tr>
                </thead>
                <tbody>
                  {records.map((record) => {
                    const { ndr } = record;
                    const statusTag = getStatusTag(ndr.status);
                    const isUpdating = updatingId === ndr.id;

                    return (
                      <tr
                        key={ndr.id}
                        className="transition-colors duration-100 hover:bg-[#fafaff]"
                      >
                        {/* Order # */}
                        <td className="border-b border-[#f7f7f7] px-4 py-2 align-middle">
                          <span className="text-[13px] font-bold text-primary">
                            #{record.orderNumber}
                          </span>
                        </td>

                        {/* Customer */}
                        <td className="border-b border-[#f7f7f7] px-4 py-2 align-middle">
                          <div>
                            <div className="text-[13px] font-semibold text-foreground">
                              {record.customerName}
                            </div>
                            {record.customerPhone && (
                              <div className="mt-0.5 text-[10px] text-text4">
                                {record.customerPhone}
                              </div>
                            )}
                          </div>
                        </td>

                        {/* Reason */}
                        <td className="border-b border-[#f7f7f7] px-4 py-2 align-middle">
                          <span className="text-xs text-text3">
                            {getReasonLabel(ndr.reason)}
                          </span>
                          {ndr.reasonDetail && (
                            <div className="mt-0.5 text-[10px] text-text4 max-w-[180px] truncate">
                              {ndr.reasonDetail}
                            </div>
                          )}
                        </td>

                        {/* Time left in the window */}
                        <td className="border-b border-[#f7f7f7] px-4 py-2 align-middle">
                          {["failed_delivery", "customer_contacted", "reattempt_scheduled"].includes(ndr.status) ? (
                            (() => {
                              const w = windowLeft(ndr.createdAt);
                              return (
                                <span
                                  className={`inline-block rounded px-2 py-0.5 text-[10px] font-semibold ${w.className}`}
                                  style={{ fontVariantNumeric: "tabular-nums" }}
                                  title="Roughly how long before the courier gives up and sends it back"
                                >
                                  {w.label}
                                </span>
                              );
                            })()
                          ) : (
                            <span className="text-[11px] text-text4">--</span>
                          )}
                        </td>

                        {/* Attempts */}
                        <td className="border-b border-[#f7f7f7] px-4 py-2 align-middle text-center">
                          <span
                            className="text-[13px] font-bold text-foreground"
                            style={{ fontVariantNumeric: "tabular-nums" }}
                          >
                            {ndr.contactAttempts}
                          </span>
                        </td>

                        {/* Status */}
                        <td className="border-b border-[#f7f7f7] px-4 py-2 align-middle">
                          <span
                            className={`inline-block rounded px-2 py-0.5 text-[10px] font-semibold ${statusTag.className}`}
                          >
                            {statusTag.label}
                          </span>
                        </td>

                        {/* Reattempt Date */}
                        <td className="border-b border-[#f7f7f7] px-4 py-2 align-middle">
                          <span
                            className="text-xs text-text3"
                            style={{ fontVariantNumeric: "tabular-nums" }}
                          >
                            {formatDate(ndr.reattemptDate)}
                          </span>
                        </td>

                        {/* Actions */}
                        <td className="border-b border-[#f7f7f7] px-4 py-2 align-middle">
                          <div className="flex items-center gap-1.5">
                            {ndr.status === "failed_delivery" && (
                              <button
                                onClick={() =>
                                  updateNdr(ndr.id, "customer_contacted")
                                }
                                disabled={isUpdating}
                                className="inline-flex min-h-7 items-center gap-1 rounded-md border border-[#fef9c3] bg-[#fffbeb] px-2 py-1 text-[10px] font-semibold text-[#854d0e] transition-all duration-150 hover:bg-[#fef3c7] disabled:opacity-50"
                              >
                                {isUpdating ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <>
                                    <Phone className="h-3 w-3" />
                                    Mark contacted
                                  </>
                                )}
                              </button>
                            )}

                            {ndr.status === "customer_contacted" && (
                              <>
                                {reattemptNdrId === ndr.id ? (
                                  <div className="flex items-center gap-1">
                                    <input
                                      type="date"
                                      value={reattemptDateInput || ""}
                                      onChange={(e) =>
                                        setReattemptDateInput(e.target.value)
                                      }
                                      min={
                                        new Date().toISOString().split("T")[0]
                                      }
                                      className="h-7 rounded-md border border-border2 bg-background px-2 text-[10px] text-foreground"
                                    />
                                    <button
                                      onClick={() =>
                                        handleScheduleReattempt(ndr.id)
                                      }
                                      disabled={!reattemptDateInput || isUpdating}
                                      className="inline-flex min-h-7 items-center gap-1 rounded-md bg-primary px-2 py-1 text-[10px] font-semibold text-primary-foreground transition-all duration-150 hover:opacity-85 disabled:opacity-50"
                                    >
                                      {isUpdating ? (
                                        <Loader2 className="h-3 w-3 animate-spin" />
                                      ) : (
                                        "Confirm"
                                      )}
                                    </button>
                                    <button
                                      onClick={() => {
                                        setReattemptNdrId(null);
                                        setReattemptDateInput(null);
                                      }}
                                      className="inline-flex min-h-7 items-center rounded-md border border-border2 px-2 py-1 text-[10px] font-semibold text-text3 hover:bg-background"
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                ) : (
                                  <button
                                    onClick={() =>
                                      handleScheduleReattempt(ndr.id)
                                    }
                                    disabled={isUpdating}
                                    className="inline-flex min-h-7 items-center gap-1 rounded-md border border-[#dbeafe] bg-[#eff6ff] px-2 py-1 text-[10px] font-semibold text-[#1e40af] transition-all duration-150 hover:bg-[#dbeafe] disabled:opacity-50"
                                  >
                                    {isUpdating ? (
                                      <Loader2 className="h-3 w-3 animate-spin" />
                                    ) : (
                                      <>
                                        <CalendarClock className="h-3 w-3" />
                                        Schedule Reattempt
                                      </>
                                    )}
                                  </button>
                                )}
                              </>
                            )}

                            {ndr.status === "reattempt_scheduled" && (
                              <>
                                <button
                                  onClick={() =>
                                    updateNdr(ndr.id, "resolved", {
                                      resolution: "delivered",
                                    })
                                  }
                                  disabled={isUpdating}
                                  className="inline-flex min-h-7 items-center gap-1 rounded-md border border-[#d1fae5] bg-[#ecfdf5] px-2 py-1 text-[10px] font-semibold text-[#065f46] transition-all duration-150 hover:bg-[#d1fae5] disabled:opacity-50"
                                >
                                  {isUpdating ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <>
                                      <CheckCircle2 className="h-3 w-3" />
                                      Mark Success
                                    </>
                                  )}
                                </button>
                                <button
                                  onClick={() =>
                                    updateNdr(ndr.id, "rto_initiated")
                                  }
                                  disabled={isUpdating}
                                  className="inline-flex min-h-7 items-center gap-1 rounded-md border border-[#ffedd5] bg-[#fff7ed] px-2 py-1 text-[10px] font-semibold text-[#9a3412] transition-all duration-150 hover:bg-[#ffedd5] disabled:opacity-50"
                                >
                                  {isUpdating ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <>
                                      <RotateCcw className="h-3 w-3" />
                                      Initiate RTO
                                    </>
                                  )}
                                </button>
                              </>
                            )}

                            {ndr.status === "rto_initiated" && (
                              <button
                                onClick={() =>
                                  updateNdr(ndr.id, "rto_delivered")
                                }
                                disabled={isUpdating}
                                className="inline-flex min-h-7 items-center gap-1 rounded-md border border-border2 bg-background px-2 py-1 text-[10px] font-semibold text-text3 transition-all duration-150 hover:bg-[#f3f4f6] disabled:opacity-50"
                              >
                                {isUpdating ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <>
                                    <Truck className="h-3 w-3" />
                                    RTO Delivered
                                  </>
                                )}
                              </button>
                            )}

                            {(ndr.status === "reattempt_success" ||
                              ndr.status === "rto_delivered" ||
                              ndr.status === "resolved") && (
                              <span className="text-[10px] font-medium text-text4">
                                --
                              </span>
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
