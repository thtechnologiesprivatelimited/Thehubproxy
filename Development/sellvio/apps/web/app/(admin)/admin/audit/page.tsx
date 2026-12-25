"use client";

import { useState, useEffect } from "react";
import { Loader2, ChevronLeft, ChevronRight } from "lucide-react";
import { getApiUrl } from "@/lib/api";

const API_URL = getApiUrl();

async function apiCall(path: string, inputData?: Record<string, unknown>) {
  const params = new URLSearchParams();
  params.set("input", JSON.stringify(inputData ?? {}));
  const res = await fetch(`${API_URL}/api/trpc/${path}?${params}`, {
    credentials: "include",
  });
  const json = await res.json();
  return json.result?.data?.json ?? json.result?.data;
}

type AuditEntry = {
  id: string;
  tenantId: string;
  userId: string;
  userName: string;
  action: string;
  entity: string;
  entityId: string | null;
  details: Record<string, unknown> | null;
  createdAt: string;
};

type AuditResponse = {
  data: AuditEntry[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
};

const actionLabels: Record<string, string> = {
  "admin.seller.toggled": "Toggled Seller Status",
  "admin.plan.changed": "Changed Plan",
  "admin.seller.deleted": "Deleted Seller",
  "admin.feature.updated": "Updated Feature Flag",
  "admin.user.force_logout": "Forced Logout",
  "admin.user.password_reset": "Reset Password",
  "admin.pricing.updated": "Updated Pricing",
};

function formatDetails(details: Record<string, unknown> | null): string {
  if (!details) return "--";
  const parts: string[] = [];
  if (details.sellerName) parts.push(`Seller: ${details.sellerName}`);
  if (details.newStatus) parts.push(`Status: ${details.newStatus}`);
  if (details.oldPlan && details.newPlan) parts.push(`${details.oldPlan} -> ${details.newPlan}`);
  if (details.sellerEmail) parts.push(`Email: ${details.sellerEmail}`);
  if (details.targetUserId) parts.push(`User: ${String(details.targetUserId).slice(0, 12)}...`);
  if (details.planId) parts.push(`Plan: ${details.planId}`);
  if (parts.length === 0) return JSON.stringify(details);
  return parts.join(" | ");
}

export default function AdminAuditPage() {
  const [data, setData] = useState<AuditResponse | null>(null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);

  const fetchAuditLogs = async (p: number) => {
    setLoading(true);
    try {
      const result = await apiCall("admin.auditLog", { page: p, pageSize: 20 });
      if (result) setData(result);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchAuditLogs(page);
  }, [page]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-xl font-semibold text-foreground">Audit Log</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          All admin actions are logged here for accountability.
        </p>
      </div>

      {/* Table */}
      <div className="rounded-xl border border-border bg-card shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]">
        {loading ? (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : !data || data.data.length === 0 ? (
          <div className="py-16 text-center">
            <p className="text-sm text-muted-foreground">No admin actions logged yet.</p>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-border">
                    <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Time
                    </th>
                    <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Admin User
                    </th>
                    <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Action
                    </th>
                    <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Details
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.data.map((entry) => (
                    <tr key={entry.id} className="border-b border-border last:border-0">
                      <td className="px-4 py-3 text-sm text-muted-foreground tabular-nums whitespace-nowrap">
                        {new Date(entry.createdAt).toLocaleString("en-IN", {
                          day: "numeric",
                          month: "short",
                          year: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </td>
                      <td className="px-4 py-3 text-sm text-foreground">
                        {entry.userName}
                      </td>
                      <td className="px-4 py-3">
                        <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-foreground">
                          {actionLabels[entry.action] || entry.action}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-sm text-muted-foreground max-w-xs truncate">
                        {formatDetails(entry.details as Record<string, unknown> | null)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            {data.totalPages > 1 && (
              <div className="flex items-center justify-between border-t border-border px-4 py-3">
                <p className="text-xs text-muted-foreground tabular-nums">
                  Page {data.page} of {data.totalPages} ({data.total} entries)
                </p>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    disabled={page <= 1}
                    className="flex h-8 w-8 items-center justify-center rounded-md border border-input text-muted-foreground transition-colors hover:bg-muted disabled:opacity-50"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <button
                    onClick={() => setPage((p) => Math.min(data.totalPages, p + 1))}
                    disabled={page >= data.totalPages}
                    className="flex h-8 w-8 items-center justify-center rounded-md border border-input text-muted-foreground transition-colors hover:bg-muted disabled:opacity-50"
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
