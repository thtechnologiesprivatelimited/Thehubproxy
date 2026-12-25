"use client";

import { useState, useEffect, useCallback } from "react";
import { useRouter } from "next/navigation";
import { apiCall } from "@/lib/api";
import {
  Search,
  Loader2,
  ChevronLeft,
  ChevronRight,
  Users,
  Download,
} from "lucide-react";
import { formatNumber } from "@/lib/utils";

type Tenant = {
  id: string;
  name: string;
  email: string;
  plan: string;
  isActive: boolean;
  approvedAt: string | null;
  orderCount: number;
  channelCount: number;
  userCount: number;
  createdAt: string;
};

type TenantsResponse = {
  tenants: Tenant[];
  total: number;
  page: number;
  pageSize: number;
};

const statusFilters = ["all", "pending", "active", "inactive"] as const;
const planFilters = ["all", "free", "starter", "growth", "professional"] as const;

const planBadgeColors: Record<string, string> = {
  free: "bg-gray-100 text-gray-700",
  starter: "bg-blue-50 text-blue-700",
  growth: "bg-purple-50 text-purple-700",
  professional: "bg-indigo-50 text-indigo-700",
};

export default function AdminSellersPage() {
  const router = useRouter();
  const [data, setData] = useState<TenantsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [planFilter, setPlanFilter] = useState<string>("all");
  // Default to "all": signups are auto-approved during beta, so the pending
  // tab is empty and reads like "no sellers registered".
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [page, setPage] = useState(1);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const pageSize = 20;

  const fetchTenants = useCallback(async () => {
    setLoading(true);
    try {
      const input: Record<string, unknown> = { page, pageSize };
      if (planFilter !== "all") input.plan = planFilter;
      if (statusFilter !== "all") input.status = statusFilter;
      if (search.trim()) input.search = search.trim();

      const params = new URLSearchParams();
      params.set("input", JSON.stringify(input));
      const result = await apiCall(`admin.tenants.list?${params}`);
      const parsed = result?.json || result;
      if (parsed) {
        setData({
          tenants: parsed.data || parsed.tenants || [],
          total: parsed.total || 0,
          page: parsed.page || 1,
          pageSize: parsed.pageSize || 20,
        });
      }
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, planFilter, statusFilter, search]);

  useEffect(() => {
    fetchTenants();
  }, [fetchTenants]);

  // Debounced search
  useEffect(() => {
    const timer = setTimeout(() => {
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  const handleToggle = async (e: React.MouseEvent, tenantId: string) => {
    e.stopPropagation();
    setTogglingId(tenantId);
    try {
      await apiCall("admin.tenants.toggle", {
        method: "POST",
        body: JSON.stringify({ tenantId }),
      });
      await fetchTenants();
    } finally {
      setTogglingId(null);
    }
  };

  const handleExportCsv = async () => {
    setExporting(true);
    try {
      const params = new URLSearchParams();
      params.set("input", JSON.stringify({}));
      const result = await apiCall(`admin.tenants.exportCsv?${params}`);
      const csvContent = result?.json || result;
      if (csvContent) {
        const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `sellvio-sellers-${new Date().toISOString().split("T")[0]}.csv`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
      }
    } finally {
      setExporting(false);
    }
  };

  const totalPages = data ? Math.ceil(data.total / pageSize) : 0;

  const getStatusDisplay = (tenant: Tenant) => {
    if (tenant.isActive) return "active";
    if (!tenant.approvedAt) return "pending";
    return "inactive";
  };

  return (
    <div className="space-y-6">
      {/* Page header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-foreground">Sellers</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Manage all registered sellers on the platform.
          </p>
        </div>
        <button
          onClick={handleExportCsv}
          disabled={exporting}
          className="flex h-10 items-center gap-2 rounded-lg border border-input bg-background px-4 text-sm font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-50"
        >
          {exporting ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Download className="h-4 w-4" />
          )}
          Export CSV
        </button>
      </div>

      {/* Status tabs */}
      <div className="flex gap-1.5 border-b border-border pb-3">
        {statusFilters.map((filter) => (
          <button
            key={filter}
            onClick={() => { setStatusFilter(filter); setPage(1); }}
            className={`rounded-lg px-4 py-2 text-sm font-medium capitalize transition-colors ${
              statusFilter === filter
                ? filter === "pending"
                  ? "bg-yellow-100 text-yellow-800"
                  : filter === "inactive"
                    ? "bg-red-50 text-red-700"
                    : "bg-primary/10 text-primary"
                : "text-muted-foreground hover:bg-muted"
            }`}
          >
            {filter === "pending" ? "Pending Approval" : filter}
          </button>
        ))}
      </div>

      {/* Search + Filters */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        {/* Search */}
        <div className="relative w-full sm:max-w-xs">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            type="text"
            placeholder="Search by name or email..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="h-10 w-full rounded-lg border border-input bg-background pl-9 pr-3 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
          />
        </div>

        {/* Plan filter buttons */}
        <div className="flex gap-1.5">
          {planFilters.map((filter) => (
            <button
              key={filter}
              onClick={() => {
                setPlanFilter(filter);
                setPage(1);
              }}
              className={`rounded-lg px-3 py-2 text-xs font-medium capitalize transition-colors ${
                planFilter === filter
                  ? "bg-foreground text-background"
                  : "bg-muted text-muted-foreground hover:bg-muted/80 hover:text-foreground"
              }`}
            >
              {filter}
            </button>
          ))}
        </div>
      </div>

      {/* Table */}
      <div className="rounded-xl border border-border bg-card shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]">
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr className="border-b border-border">
                <th className="px-5 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Name
                </th>
                <th className="px-5 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Email
                </th>
                <th className="px-5 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Plan
                </th>
                <th className="px-5 py-3 text-right text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Orders
                </th>
                <th className="px-5 py-3 text-right text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Channels
                </th>
                <th className="px-5 py-3 text-center text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Status
                </th>
                <th className="px-5 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Joined
                </th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={7} className="py-16 text-center">
                    <Loader2 className="mx-auto h-5 w-5 animate-spin text-muted-foreground" />
                  </td>
                </tr>
              ) : data && data.tenants.length > 0 ? (
                data.tenants.map((tenant) => {
                  const tenantStatus = getStatusDisplay(tenant);
                  return (
                    <tr
                      key={tenant.id}
                      onClick={() => router.push(`/admin/sellers/${tenant.id}`)}
                      className="cursor-pointer border-b border-border last:border-0 transition-colors hover:bg-muted/50"
                    >
                      <td className="px-5 py-3.5 text-sm font-medium text-foreground">
                        {tenant.name}
                      </td>
                      <td className="px-5 py-3.5 text-sm text-muted-foreground">
                        {tenant.email}
                      </td>
                      <td className="px-5 py-3.5">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-medium capitalize ${
                            planBadgeColors[tenant.plan] || "bg-gray-100 text-gray-700"
                          }`}
                        >
                          {tenant.plan}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 text-right text-sm tabular-nums text-foreground">
                        {formatNumber(tenant.orderCount)}
                      </td>
                      <td className="px-5 py-3.5 text-right text-sm tabular-nums text-foreground">
                        {tenant.channelCount}
                      </td>
                      <td className="px-5 py-3.5 text-center" onClick={(e) => e.stopPropagation()}>
                        {tenantStatus === "active" ? (
                          <div className="flex items-center justify-center gap-2">
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-[10px] font-semibold text-emerald-700">
                              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                              Active
                            </span>
                            <button
                              onClick={(e) => handleToggle(e, tenant.id)}
                              disabled={togglingId === tenant.id}
                              className="rounded px-2 py-1 text-[10px] font-medium text-red-600 hover:bg-red-50"
                            >
                              {togglingId === tenant.id ? <Loader2 className="h-3 w-3 animate-spin" /> : "Disable"}
                            </button>
                          </div>
                        ) : tenantStatus === "pending" ? (
                          <div className="flex items-center justify-center gap-2">
                            <button
                              onClick={(e) => handleToggle(e, tenant.id)}
                              disabled={togglingId === tenant.id}
                              className="rounded-md bg-emerald-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-700"
                            >
                              {togglingId === tenant.id ? <Loader2 className="h-3 w-3 animate-spin" /> : "Approve"}
                            </button>
                            <button
                              onClick={(e) => { e.stopPropagation(); }}
                              className="rounded-md border border-red-200 px-3 py-1.5 text-[11px] font-semibold text-red-600 hover:bg-red-50"
                            >
                              Decline
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center justify-center gap-2">
                            <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2.5 py-1 text-[10px] font-semibold text-red-700">
                              <span className="h-1.5 w-1.5 rounded-full bg-red-500" />
                              Inactive
                            </span>
                            <button
                              onClick={(e) => handleToggle(e, tenant.id)}
                              disabled={togglingId === tenant.id}
                              className="rounded px-2 py-1 text-[10px] font-medium text-emerald-600 hover:bg-emerald-50"
                            >
                              {togglingId === tenant.id ? <Loader2 className="h-3 w-3 animate-spin" /> : "Re-enable"}
                            </button>
                          </div>
                        )}
                      </td>
                      <td className="px-5 py-3.5 text-sm text-muted-foreground">
                        {new Date(tenant.createdAt).toLocaleDateString("en-IN", {
                          day: "numeric",
                          month: "short",
                          year: "numeric",
                        })}
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={7} className="py-16 text-center">
                    <div className="flex flex-col items-center gap-3">
                      <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted">
                        <Users className="h-5 w-5 text-muted-foreground" />
                      </div>
                      <p className="text-sm font-medium text-foreground">
                        No sellers found
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {search
                          ? "Try adjusting your search or filter."
                          : "No sellers have registered yet."}
                      </p>
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {data && totalPages > 1 && (
          <div className="flex items-center justify-between border-t border-border px-5 py-3">
            <p className="text-xs text-muted-foreground">
              Showing {(page - 1) * pageSize + 1}--
              {Math.min(page * pageSize, data.total)} of{" "}
              {formatNumber(data.total)} sellers
            </p>
            <div className="flex items-center gap-1">
              <button
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page === 1}
                className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted disabled:opacity-40"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="px-2 text-xs tabular-nums text-muted-foreground">
                {page} / {totalPages}
              </span>
              <button
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={page === totalPages}
                className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted disabled:opacity-40"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
