"use client";

import { useState, useEffect, useCallback } from "react";
import { Loader2, FileText, ChevronLeft, ChevronRight } from "lucide-react";
import { getApiUrl } from "@/lib/api";

import { showToast } from "@/lib/toast";

const API_URL = getApiUrl();

type AuditEntry = {
  id: string;
  userId: string;
  userName: string;
  action: string;
  entity: string;
  entityId: string | null;
  details: Record<string, any> | null;
  createdAt: string;
};

function timeAgo(dateStr: string): string {
  const diff = Date.now() - new Date(dateStr).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(dateStr).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function getActionBadge(action: string): { label: string; bg: string; color: string } {
  if (action.includes("created") || action.includes("connected")) {
    return { label: "Created", bg: "#052e16", color: "#4ade80" };
  }
  if (action.includes("updated") || action.includes("sent") || action.includes("invite")) {
    return { label: "Updated", bg: "#172554", color: "#60a5fa" };
  }
  if (action.includes("deleted") || action.includes("disconnected")) {
    return { label: "Deleted", bg: "#450a0a", color: "#f87171" };
  }
  return { label: "Action", bg: "#1e1e22", color: "#9ca3af" };
}

function formatAction(action: string): string {
  return action
    .replace(/\./g, " ")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function formatDetails(details: Record<string, any> | null): string {
  if (!details) return "";
  const parts: string[] = [];
  for (const [key, value] of Object.entries(details)) {
    if (value !== undefined && value !== null) {
      parts.push(`${key}: ${value}`);
    }
  }
  return parts.join(" | ");
}

export default function ActivityPage() {
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const pageSize = 30;

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      params.set("input", JSON.stringify({ page, pageSize }));
      const res = await fetch(`${API_URL}/api/trpc/audit.list?${params}`, {
        credentials: "include",
      });
      const d = await res.json();
      const result = d.result?.data?.json;
      if (result) {
        setEntries(result.data || []);
        setTotal(result.total || 0);
      }
    } catch {
      showToast("Failed to load activity log", "error");
    } finally {
      setLoading(false);
    }
  }, [page]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const totalPages = Math.ceil(total / pageSize);

  return (
    <div className="mx-auto max-w-4xl">
      {/* Header */}
      <div className="mb-4 flex items-center gap-2">
        <FileText className="h-5 w-5 text-text3" />
        <h1 className="text-base font-semibold text-foreground">Activity Log</h1>
        <span className="text-xs text-text4">
          {total} event{total !== 1 ? "s" : ""}
        </span>
      </div>

      {/* Table */}
      <div className="overflow-hidden rounded-lg border border-border bg-card">
        {loading ? (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="h-5 w-5 animate-spin text-text4" />
          </div>
        ) : entries.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 py-16">
            <FileText className="h-8 w-8 text-text4" />
            <div className="text-sm text-text3">No activity yet</div>
            <div className="text-xs text-text4">
              Actions like updating orders, creating products, and connecting channels will appear here.
            </div>
          </div>
        ) : (
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-border bg-background">
                <th className="px-4 py-2.5 font-medium text-text3">Time</th>
                <th className="px-4 py-2.5 font-medium text-text3">User</th>
                <th className="px-4 py-2.5 font-medium text-text3">Action</th>
                <th className="px-4 py-2.5 font-medium text-text3">Entity</th>
                <th className="px-4 py-2.5 font-medium text-text3 max-md:hidden">Details</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => {
                const badge = getActionBadge(entry.action);
                return (
                  <tr
                    key={entry.id}
                    className="border-b border-border last:border-b-0 hover:bg-background transition-colors duration-100"
                  >
                    <td className="whitespace-nowrap px-4 py-2.5 tabular-nums text-text3">
                      {timeAgo(entry.createdAt)}
                    </td>
                    <td className="px-4 py-2.5 font-medium text-foreground">
                      {entry.userName}
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className="inline-block rounded px-1.5 py-0.5 text-[10px] font-semibold"
                        style={{ background: badge.bg, color: badge.color }}
                      >
                        {badge.label}
                      </span>
                      <span className="ml-1.5 text-text3">
                        {formatAction(entry.action)}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 capitalize text-text3">
                      {entry.entity}
                      {entry.entityId && (
                        <span className="ml-1 font-mono text-[10px] text-text4">
                          {entry.entityId.slice(0, 8)}...
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-text4 max-md:hidden">
                      {formatDetails(entry.details)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}

        {/* Pagination */}
        {totalPages > 1 && (
          <div className="flex items-center justify-between border-t border-border px-4 py-2.5">
            <span className="text-xs text-text4">
              Page {page} of {totalPages}
            </span>
            <div className="flex items-center gap-1">
              <button
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page <= 1}
                className="flex h-7 w-7 items-center justify-center rounded-md border border-border2 text-text3 hover:bg-background disabled:opacity-30"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={page >= totalPages}
                className="flex h-7 w-7 items-center justify-center rounded-md border border-border2 text-text3 hover:bg-background disabled:opacity-30"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
